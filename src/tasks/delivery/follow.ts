import { refreshConfirmedProject, refreshTarget } from '#projects/refresh-confirmed.ts'
import { log } from '#app/diagnostics.ts'
import { mergeObservation } from './merge-observation.ts'
import { sendReply } from '#workers/reply.ts'
import { decideLink } from './links.ts'
import { TITAN_CARD } from '#titan/identity.ts'
import type { TitanState } from '#app/model.ts'
import type { Card } from '#tasks/model.ts'
import { failedChecks, newChangeRequests, newlyConflicting, type Link } from './model.ts'
import { liveTask } from '#tasks/select.ts'
import {
  ghAxiErrorCode,
  pullRequestChangeRequests,
  pullRequestMergeability,
  pullRequestRef,
  pullRequestStatus,
  type PullRequestMergeability,
  type PullRequestStatus,
} from '#integrations/github/pull-request.ts'
import { pullRequestMergeOutcome, type MergeOutcome } from '#integrations/github/merge-evidence.ts'
import { drainSpool } from '#integrations/hooks/ingest.ts'
import { loadTitan } from '#app/store.ts'
import { FAILED_READ_NOTICE_THRESHOLD, UNRESOLVED_RETRIES, type followSchedule } from './follow-schedule.ts'
import { withWriter } from '#app/writer.ts'

// Active work and pending checks use this interval; idle links back off.
export const FOLLOW_POLL_MS = 60_000

// Every open pull request linked to a live task, until it merges or closes.
export function followedLinks({ state }: { state: TitanState }): {
  card: Card
  link: Link
}[] {
  return Object.values(state.cards)
    .filter(card => card.id !== TITAN_CARD && liveTask({ card }))
    .flatMap(card => card.links
      .filter(link => link.kind === 'github_pr' && link.state !== 'merged' && link.state !== 'closed')
      .map(link => ({
        card,
        link,
      })))
}

export function needsPullRequestFollow({ state }: { state: TitanState }): boolean {
  if (followedLinks({ state }).length > 0) {
    return true
  }

  return Object.values(state.cards).some(card => card.links.some(link => refreshTarget({
    state,
    card,
    link,
  })))
}

function workerNews({
  card,
  link,
  observed,
  status,
  base,
}: {
  card: Card
  link: Link
  observed: Link
  status: PullRequestStatus
  base?: string
}): string | undefined {
  if (status.state !== 'open') {
    return undefined
  }

  const pr = pullRequestRef({ url: link.url })
  const repo = pr ? ` --repo ${pr.repo}` : ''
  const number = pr ? pr.number : link.url
  const news: string[] = []

  if (base && newlyConflicting({
    before: link,
    after: observed,
  })) {
    news.push(`${link.url} has conflicts with \`${base}\`. Fetch the latest base branch from the pull request's repository, merge it into your branch, resolve the conflicts, run the checks and push.`)
  }

  const requested = newChangeRequests({
    before: link,
    after: observed,
  })

  if (requested.length) {
    news.push(`Changes requested by ${requested.join(', ')} on ${link.url}. Read the review with \`gh-axi pr view ${number}${repo} --reviews\`, address it on your branch and push.`)
  }

  if (status.checks.failed > failedChecks({ checks: link.checks })) {
    news.push(`Checks failed on ${link.url}: ${status.checks.summary}. Read them with \`gh-axi pr checks ${number}${repo}\`, fix them on your branch and push. If you cannot fix them, append a blocked line to worker.log with what you found.`)
  }

  if (link.comments !== undefined && status.comments > link.comments) {
    const count = status.comments - link.comments
    news.push(`${count} new review ${count === 1 ? 'comment' : 'comments'} on ${link.url}. Read them with \`gh-axi pr view ${number}${repo} --comments --reviews\`, address each one on your branch and push. Do not reply on the pull request: your replies would come back to you as new comments. For a comment that asks for something outside this task, append \`needs-you: <question>\` to \`$OTHRYS_TASK_DIR/worker.log\`.`)
  }

  const finished = link.checks !== undefined && link.checks !== status.checks.summary
    && status.checks.pending === 0 && status.checks.failed === 0

  if (finished && (card.sessionActivity ?? card.activity) !== 'working') {
    news.push(`Checks finished on ${link.url}: ${status.checks.summary}.`)
  }

  return news.length ? news.join('\n\n') : undefined
}

async function tellWorker({
  titanId,
  card,
  text,
  id,
}: {
  titanId: string
  card: Card
  text: string
  id: string
}): Promise<void> {
  const session = card.sessionIds?.[0]

  if (!session) {
    return
  }

  try {
    await sendReply({
      titanId,
      request: {
        card: card.id,
        expectedSession: session,
        text,
        actor: 'othrys',
        id,
      },
    })
  } catch (error) {
    // A worker that cannot take it leaves the change on the card, where Titan reads it.
    log({
      level: 'warn',
      operation: 'follow.notify',
      titanId,
      taskId: card.id,
      error,
    })
  }
}

const unreadNoticePrefix = ({ url }: { url: string }) => `Othrys could not read ${url}: `

async function recordUnreadNotice({
  titanId,
  card,
  link,
  why,
  clear,
  suspended = false,
  readStillCurrent,
}: {
  titanId: string
  card: Card
  link: Link
  why: string
  clear: string
  suspended?: boolean
  readStillCurrent: () => boolean
}): Promise<void> {
  const at = new Date().toISOString()
  const prefix = unreadNoticePrefix({ url: link.url })
  const reason = `${prefix}${why}`

  await withWriter({
    titanId,
    fn: ({ writer }) => {
      drainSpool({ writer })
      const latest = writer.state.cards[card.id]
      const current = latest?.links.find(l => l.url === link.url)

      if (!readStillCurrent() || !latest || !liveTask({ card: latest }) || !current
        || current.state === 'closed' || current.state === 'merged') {
        return
      }

      const notices = latest.notices ?? []

      if (current.unreadSince && (!suspended || notices.some(notice => notice.reason === reason))) {
        return
      }

      const decision = decideLink({
        state: writer.state,
        ref: card.id,
        url: link.url,
        link: {
          ...current,
          unreadSince: current.unreadSince ?? at,
        },
        meta: {
          actor: 'othrys',
          at,
        },
      })

      if (!('event' in decision)) {
        return
      }

      writer.append({
        event: {
          ...decision.event,
          notices: [
            ...notices.filter(notice => !notice.reason.startsWith(prefix)),
            {
              task: card.id,
              reason,
              clear,
            },
          ],
        },
      })
    },
  })
}

export async function followPullRequests({
  titanId,
  readStatus = pullRequestStatus,
  tell = tellWorker,
  active = () => true,
  readOutcome = pullRequestMergeOutcome,
  schedule,
}: {
  titanId: string
  readStatus?: typeof pullRequestStatus
  tell?: typeof tellWorker
  active?(): boolean
  schedule?: ReturnType<typeof followSchedule>
  readOutcome?: typeof pullRequestMergeOutcome
}): Promise<void> {
  const state = loadTitan({ titanId }).state

  if (!active()) {
    return
  }

  for (const card of Object.values(state.cards)) {
    if (!active()) {
      return
    }

    for (const link of card.links) {
      if (link.state !== 'merged' || !link.mergeProof) {
        continue
      }

      const pendingRefresh = refreshTarget({
        state,
        card,
        link,
      })

      if (!pendingRefresh) {
        continue
      }

      await refreshConfirmedProject({
        titanId,
        cardId: card.id,
        url: link.url,
        proof: link.mergeProof,
      })
    }
  }

  for (const {
    card,
    link,
  } of followedLinks({ state: loadTitan({ titanId }).state })) {
    if (!active()) {
      return
    }

    if (schedule && !schedule.due({
      card,
      link,
    })) {
      continue
    }

    let status: PullRequestStatus | undefined
    let mergeability: PullRequestMergeability | undefined
    let reviewedChangeRequests: string[] | undefined
    const started = schedule?.generation({ task: card.id })

    const readStillCurrent = () => {
      const currentGeneration = schedule?.generation({ task: card.id })

      return active() && started === currentGeneration
    }

    const reading = performance.now()

    try {
      try {
        status = await readStatus({ url: link.url })
      } catch (error) {
        if (ghAxiErrorCode({ error }) !== 'NOT_FOUND') {
          throw error
        }
      }

      if (status?.state === 'open') {
        mergeability = await pullRequestMergeability({ url: link.url })
        const reviewsDue = link.reviewedReviewCount !== status.reviewCount
          || Boolean(link.changesRequested?.length)

        if (reviewsDue) {
          reviewedChangeRequests = await pullRequestChangeRequests({
            url: link.url,
            author: mergeability.author,
          })
        }
      }

      log({
        operation: 'follow.read',
        titanId,
        taskId: card.id,
        status: status ? 'found' : 'missing',
        ms: performance.now() - reading,
      })
    } catch (error) {
      log({
        level: 'warn',
        operation: 'follow.read',
        ms: performance.now() - reading,
        titanId,
        taskId: card.id,
        error,
      })

      if (!status) {
        if (!readStillCurrent()) {
          continue
        }

        const { consecutiveFailures } = schedule?.read({
          card,
          link,
          result: 'failed',
          started,
        }) ?? { consecutiveFailures: 0 }

        if (consecutiveFailures >= FAILED_READ_NOTICE_THRESHOLD && !link.unreadSince) {
          const code = ghAxiErrorCode({ error })

          await recordUnreadNotice({
            titanId,
            card,
            link,
            readStillCurrent,
            why: `its last ${FAILED_READ_NOTICE_THRESHOLD} reads failed${code ? ` (gh-axi: ${code})` : ''}`,
            clear: 'Run `othrys setup check` and check gh-axi’s GitHub login; the server log has each error as follow.read',
          })
        }

        continue
      }
    }

    if (!readStillCurrent()) {
      continue
    }

    if (!status) {
      const result = schedule?.read({
        card,
        link,
        result: 'missing',
        started,
      })

      if (result?.suspended) {
        log({
          level: 'warn',
          operation: 'follow.suspend',
          titanId,
          taskId: card.id,
          count: UNRESOLVED_RETRIES,
        })
        await recordUnreadNotice({
          titanId,
          card,
          link,
          readStillCurrent,
          suspended: true,
          why: `its last ${UNRESOLVED_RETRIES} reads found no pull request, so Othrys stopped following it`,
          clear: `Check the link, then run \`othrys task refresh-links ${card.id}\``,
        })
      }

      continue
    }

    let outcome: MergeOutcome | undefined

    if (status.state === 'merged' || link.mergeAttempt) {
      outcome = await readOutcome({ url: link.url })
    }

    if (!readStillCurrent()) {
      continue
    }

    if (status.state !== 'merged' || outcome?.outcome === 'merged') {
      schedule?.read({
        card,
        link,
        result: 'found',
        started,
      })
    } else {
      schedule?.clearFailures({
        card,
        link,
      })
    }

    let observedState = status.state

    if (outcome?.outcome === 'merged') {
      observedState = 'merged'
    } else if (status.state === 'merged') {
      observedState = link.state ?? 'open'
    }

    const sameOutcome = !link.mergeAttempt || (link.mergeAttempt.outcome === outcome?.outcome
      && (outcome?.outcome === 'merged' || link.mergeAttempt.detail === outcome?.detail))
    const conflicts = mergeability?.conflicts ?? link.conflicts
    const changesRequested = reviewedChangeRequests ?? link.changesRequested
    const reviewedReviewCount = reviewedChangeRequests === undefined
      ? link.reviewedReviewCount
      : status.reviewCount
    const known = link.state === observedState && link.checks === status.checks.summary
      && link.comments === status.comments && link.draft === status.draft
      && link.conflicts === conflicts && link.changesRequested?.join() === changesRequested?.join()
      && link.reviewedReviewCount === reviewedReviewCount
      && (status.title === undefined || link.title === status.title)
      && sameOutcome && !link.unreadSince

    if (known) {
      continue
    }

    const at = new Date().toISOString()
    const recorded = await withWriter({
      titanId,
      fn: ({ writer }) => {
        drainSpool({ writer })
        const latest = writer.state.cards[card.id]
        const current = latest?.links.find(l => l.url === link.url)
        const settled = current?.state === 'merged' || current?.state === 'closed'

        if (!readStillCurrent() || !latest || !liveTask({ card: latest }) || !current || settled) {
          return undefined
        }

        let observedLink: Link = {
          ...current,
          state: observedState,
          checks: status.checks.summary,
          comments: status.comments,
          draft: status.draft,
          checkedAt: at,
          unreadSince: undefined,
        }

        if (status.title !== undefined) {
          observedLink.title = status.title
        }

        if (mergeability?.conflicts !== undefined) {
          observedLink.conflicts = mergeability.conflicts
        }

        if (reviewedChangeRequests !== undefined) {
          observedLink.changesRequested = reviewedChangeRequests
          observedLink.reviewedReviewCount = status.reviewCount
        }

        if (outcome) {
          observedLink = mergeObservation({
            link: observedLink,
            outcome,
            at,
          })
        }

        const decision = decideLink({
          state: writer.state,
          ref: card.id,
          url: link.url,
          link: observedLink,
          meta: {
            actor: 'othrys',
            at,
          },
        })

        if (!('event' in decision)) {
          return undefined
        }

        const event: typeof decision.event & { notices?: Card['notices'] } = { ...decision.event }

        if (current.unreadSince) {
          const prefix = unreadNoticePrefix({ url: link.url })
          event.notices = (latest.notices ?? []).filter(notice => !notice.reason.startsWith(prefix))
        }

        writer.append({ event })

        return {
          card: latest,
          link: current,
          observed: observedLink,
          event: decision.event.id,
        }
      },
    })

    if (!recorded) {
      continue
    }

    if (outcome?.outcome === 'merged') {
      await refreshConfirmedProject({
        titanId,
        cardId: card.id,
        url: link.url,
        proof: {
          head: outcome.head,
          commit: outcome.commit,
          confirmedAt: at,
        },
      })
    }

    const news = workerNews({
      card: recorded.card,
      link: recorded.link,
      observed: recorded.observed,
      status,
      base: mergeability?.base,
    })

    if (news) {
      await tell({
        titanId,
        card: recorded.card,
        text: news,
        id: `follow:${recorded.event}`,
      })
    }
  }
}
