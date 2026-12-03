import { refreshConfirmedProject, refreshTarget } from '#projects/refresh-confirmed.ts'
import { log } from '#app/diagnostics.ts'
import { mergeObservation } from './merge-observation.ts'
import { sendReply } from '#workers/reply.ts'
import { decideLink } from './links.ts'
import { TITAN_CARD } from '#titan/identity.ts'
import type { TitanState } from '#app/model.ts'
import type { Card } from '#tasks/model.ts'
import { failedChecks, type Link } from './model.ts'
import { liveTask } from '#tasks/select.ts'
import { pullRequestRef, pullRequestStatus, type PullRequestStatus } from '#integrations/github/pull-request.ts'
import { pullRequestMergeOutcome, type MergeOutcome } from '#integrations/github/merge-evidence.ts'
import { drainSpool } from '#integrations/hooks/ingest.ts'
import { loadTitan } from '#app/store.ts'
import { FAILED_READ_STREAK, UNRESOLVED_RETRIES, type followSchedule } from './follow-schedule.ts'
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

// What the task's own worker should hear about this change, if anything. Comments count from the first read, which only sets their baseline.
function workerNews({
  card,
  link,
  status,
}: {
  card: Card
  link: Link
  status: PullRequestStatus
}): string | undefined {
  if (status.state !== 'open') {
    return undefined
  }

  const pr = pullRequestRef({ url: link.url })
  const repo = pr ? ` --repo ${pr.repo}` : ''
  const number = pr ? pr.number : link.url
  const news: string[] = []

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

const unreadReason = ({ url }: { url: string }) => `Othrys could not read ${url}`

// gh-axi names what went wrong on a `code:` line, such as AUTH_REQUIRED or RATE_LIMITED.
function ghAxiCode({ error }: { error: unknown }): string | undefined {
  const output = (error as { stdout?: unknown }).stdout

  return typeof output === 'string' ? /^code: (\S+)$/m.exec(output)?.[1] : undefined
}

// Saves on the link that its reads keep failing, and says so once on the card; single failures stay in the server log.
async function markUnread({
  titanId,
  card,
  link,
  why,
  clear,
}: {
  titanId: string
  card: Card
  link: Link
  why: string
  clear: string
}): Promise<void> {
  const at = new Date().toISOString()

  await withWriter({
    titanId,
    fn: ({ writer }) => {
      drainSpool({ writer })
      const latest = writer.state.cards[card.id]
      const current = latest?.links.find(l => l.url === link.url)

      if (!latest || !current || current.unreadSince) {
        return
      }

      const decision = decideLink({
        state: writer.state,
        ref: card.id,
        url: link.url,
        link: {
          ...current,
          unreadSince: at,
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
            ...latest.notices ?? [],
            {
              task: card.id,
              reason: `${unreadReason({ url: link.url })}: ${why}`,
              clear,
            },
          ],
        },
      })
    },
  })
}

// Reads each followed pull request once; a change is recorded on its link, and failed checks or new review comments go to the task's worker.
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
    const started = schedule?.generation({ task: card.id })

    const reading = performance.now()

    try {
      status = await readStatus({ url: link.url })
      log({
        operation: 'follow.read',
        titanId,
        taskId: card.id,
        status: status ? 'found' : 'missing',
        ms: performance.now() - reading,
      })
    } catch (error) {
      schedule?.read({
        card,
        link,
        result: 'failed',
        started,
      })
      log({
        level: 'warn',
        operation: 'follow.read',
        ms: performance.now() - reading,
        titanId,
        taskId: card.id,
        error,
      })

      if (schedule?.failedReads({
        card,
        link,
      }) === FAILED_READ_STREAK) {
        const code = ghAxiCode({ error })

        await markUnread({
          titanId,
          card,
          link,
          why: `its last ${FAILED_READ_STREAK} reads failed${code ? ` (gh-axi: ${code})` : ''}`,
          clear: 'Run `othrys setup check` and check gh-axi’s GitHub login; the server log has each error as follow.read',
        })
      }

      continue
    }

    const currentGeneration = () => !schedule || started === schedule.generation({ task: card.id })

    if (!currentGeneration()) {
      continue
    }

    if (!status) {
      const suspended = schedule?.read({
        card,
        link,
        result: 'missing',
        started,
      })

      if (suspended) {
        log({
          level: 'warn',
          operation: 'follow.suspend',
          titanId,
          taskId: card.id,
          count: UNRESOLVED_RETRIES,
        })
        await markUnread({
          titanId,
          card,
          link,
          why: `its last ${UNRESOLVED_RETRIES} reads found no pull request, so Othrys stopped following it`,
          clear: `Check the link, then run \`othrys task refresh-links ${card.id}\``,
        })
      }

      continue
    }

    if (!active()) {
      return
    }

    let outcome: MergeOutcome | undefined

    if (status.state === 'merged' || link.mergeAttempt) {
      outcome = await readOutcome({ url: link.url })
    }

    if (!active()) {
      return
    }

    if (!currentGeneration()) {
      continue
    }

    if (status.state !== 'merged' || outcome?.outcome === 'merged') {
      schedule?.read({
        card,
        link,
        result: 'found',
        started,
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
    const known = link.state === observedState && link.checks === status.checks.summary
      && link.comments === status.comments && link.draft === status.draft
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

        if (!latest || !current || settled) {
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

        // A good read lifts the card notice its failed reads left.
        const unread = unreadReason({ url: link.url })
        const notices = current.unreadSince
          ? (latest.notices ?? []).filter(notice => !notice.reason.startsWith(unread))
          : undefined

        writer.append({
          event: notices ? {
            ...decision.event,
            notices,
          } : decision.event,
        })

        return {
          card: latest,
          link: current,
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
      status,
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
