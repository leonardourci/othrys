import { refreshConfirmedProject, refreshTarget } from '#projects/refresh-confirmed.ts'
import { log } from '#diagnostics/diagnostics.ts'
import { attemptFailed, mergeObservation } from './merge-observation.ts'
import { announceAutoMerge } from './announce-auto-merge.ts'
import { OTHRYS_ACTOR } from '#titan/actors.ts'
import { sendReply } from '#messages/reply.ts'
import { decideLink } from './links.ts'
import { TITAN_CARD } from '#titan/identity.ts'
import type { TitanState } from '#store/model.ts'
import type { Card } from '#tasks/model.ts'
import { checksGreen, failedChecks, newChangeRequests, newlyConflicting, type Link, type PendingWorkflow } from './model.ts'
import { liveTask, taskDone } from '#tasks/select.ts'
import { githubErrorCode, githubRefused } from '#github/api.ts'
import { pullRequestChangeRequests, pullRequestRef, pullRequestObservation, type PullRequestMergeability, type PullRequestObservation } from '#github/pull-request.ts'
import { pullRequestMergeOutcome, type MergeOutcome } from '#github/merge-evidence.ts'
import { drainSpool } from '#hooks/ingest.ts'
import { loadTitan } from '#store/store.ts'
import { FAILED_READ_NOTICE_THRESHOLD, UNRESOLVED_RETRIES, type followSchedule } from './follow-schedule.ts'
import { withWriter } from '#store/writer.ts'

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

// GitHub's start time is when the run was created, so a run that waited first counts from when Othrys saw it running.
function pendingSince({
  run,
  saved,
  at,
}: {
  run: PendingWorkflow
  saved?: PendingWorkflow
  at: string
}): string {
  const startedByGithub = run.since ?? saved?.since ?? at

  if (run.status !== 'in_progress' || !saved) {
    return startedByGithub
  }

  if (saved.status !== 'in_progress') {
    return at
  }

  const seenRunning = saved.since ?? startedByGithub

  return Date.parse(seenRunning) > Date.parse(startedByGithub) ? seenRunning : startedByGithub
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
  status: PullRequestObservation
  base?: string
}): string | undefined {
  if (status.state !== 'open' || taskDone({ card })) {
    return undefined
  }

  const pr = pullRequestRef({ url: observed.url })
  const repo = pr ? ` --repo ${pr.repo}` : ''
  const number = pr ? pr.number : observed.url
  const news: string[] = []
  const checks = status.checks

  if (base && newlyConflicting({
    before: link,
    after: observed,
  })) {
    news.push(`${observed.url} has conflicts with \`${base}\`. Fetch the latest base branch from the pull request's repository, merge it into your branch, resolve the conflicts, run the checks and push.`)
  }

  const requested = newChangeRequests({
    before: link,
    after: observed,
  })

  if (requested.length) {
    news.push(`Changes requested by ${requested.join(', ')} on ${observed.url}. Read the review with \`gh-axi pr view ${number}${repo} --reviews\`, address it on your branch and push.`)
  }

  if (checks && checks.failed > failedChecks({ checks: link.checks })) {
    news.push(`Checks failed on ${observed.url}: ${checks.summary}. Read them with \`gh-axi pr checks ${number}${repo}\`, fix them on your branch and push. If you cannot fix them, append a blocked line to worker.log with what you found.`)
  }

  if (checks?.cancelledRun && observed.cancelledRun !== link.cancelledRun) {
    news.push(`The checks on ${observed.url} were cancelled: ${checks.summary}. Nothing failed. When you want them, start them again with \`gh-axi run rerun ${checks.cancelledRun.id}${repo}\`.`)
  }

  if (link.comments !== undefined && status.comments > link.comments) {
    const count = status.comments - link.comments
    news.push(`${count} new review ${count === 1 ? 'comment' : 'comments'} on ${observed.url}. Read them with \`gh-axi pr view ${number}${repo} --comments --reviews\`, address each one on your branch and push. Do not reply on the pull request: your replies would come back to you as new comments. For a comment that asks for something outside this task, ask Titan: append \`reply: <question>\` to \`$OTHRYS_TASK_DIR/worker.log\`, and end the turn on \`waiting: Titan: <what>\`.`)
  }

  const finished = checks && link.checks !== undefined
    && link.checks !== checks.summary && checksGreen({ checks: checks.summary })

  if (finished && (card.sessionActivity ?? card.activity) !== 'working') {
    news.push(`Checks finished on ${observed.url}: ${checks.summary}.`)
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

async function recordUnreadLink({
  titanId,
  card,
  link,
  reason,
  clear = '',
  readStillCurrent,
}: {
  titanId: string
  card: Card
  link: Link
  reason: string
  clear?: string
  readStillCurrent: () => boolean
}): Promise<void> {
  const at = new Date().toISOString()

  await withWriter({
    titanId,
    fn: ({ writer }) => {
      drainSpool({ writer })
      const latest = writer.state.cards[card.id]
      const current = latest?.links.find(l => l.url === link.url)

      if (!readStillCurrent() || !latest || !liveTask({ card: latest }) || !current
        || current.state === 'closed' || current.state === 'merged' || current.unread?.reason === reason) {
        return
      }

      const decision = decideLink({
        state: writer.state,
        ref: card.id,
        url: link.url,
        link: {
          ...current,
          unread: {
            since: current.unread?.since ?? at,
            reason,
            clear,
          },
        },
        meta: {
          actor: 'othrys',
          at,
        },
      })

      if ('event' in decision) {
        writer.append({ event: decision.event })
      }
    },
  })
}

export async function followPullRequests({
  titanId,
  readStatus = pullRequestObservation,
  tell = tellWorker,
  active = () => true,
  readOutcome = pullRequestMergeOutcome,
  schedule,
}: {
  titanId: string
  readStatus?: typeof pullRequestObservation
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

    let status: PullRequestObservation | undefined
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
        if (githubErrorCode({ error }) !== 'NOT_FOUND') {
          throw error
        }
      }

      if (status?.state === 'open') {
        mergeability = status.mergeability
        const reviewsDue = link.reviewedReviewCount !== status.reviewCount
          || Boolean(link.changesRequested?.length)

        if (reviewsDue) {
          reviewedChangeRequests = await pullRequestChangeRequests({
            url: status.url ?? link.url,
            author: mergeability?.author,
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
      if (githubRefused({ error }) && !status) {
        continue
      }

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

        if (consecutiveFailures >= FAILED_READ_NOTICE_THRESHOLD && !link.unread) {
          const code = githubErrorCode({ error })

          await recordUnreadLink({
            titanId,
            card,
            link,
            readStillCurrent,
            ...code === 'AUTH_REQUIRED' ? {
              reason: 'GitHub is signed out',
              clear: 'gh auth login',
            } : { reason: 'GitHub can’t be reached, trying again' },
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
        await recordUnreadLink({
          titanId,
          card,
          link,
          readStillCurrent,
          reason: 'GitHub has no pull request at this link',
        })
      }

      continue
    }

    let outcome: MergeOutcome | undefined

    if (status.state === 'merged' || link.mergeAttempt) {
      outcome = await readOutcome({ url: status.url ?? link.url })
    }

    if (!readStillCurrent()) {
      continue
    }

    if (status.state !== 'merged' || outcome?.outcome === 'merged') {
      schedule?.read({
        card,
        link: {
          ...link,
          url: status.url ?? link.url,
        },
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
    const checks = status.checks
    const checksPending = status.state === 'open' && (checks?.pending ?? 0) > 0
    const hadPendingChecks = link.pendingChecksSince !== undefined
    const pendingStateUnchanged = !checks || checksPending === hadPendingChecks
    const sameUrl = status.url === undefined || link.url === status.url
    const workflowTimingUnavailable = status.pendingWorkflows === null
    const checksHead = checks ? status.head : link.checksHead
    const cancelledRun = checks?.cancelledRun
      ? `${checks.cancelledRun.id}:${checks.cancelledRun.lastCheck}`
      : link.cancelledRun
    const at = new Date().toISOString()
    const mergeFailed = link.mergeAttempt && outcome && attemptFailed({
      attempt: link.mergeAttempt,
      outcome,
      at,
    })

    const workflowsFor = ({ current }: { current: Link }) => {
      if (!checks) {
        return current.pendingWorkflows
      }

      const previous = current.checksHead === checksHead
        ? current.pendingWorkflows
        : undefined

      if (workflowTimingUnavailable) {
        return previous
      }

      return status.pendingWorkflows?.map(run => ({
        ...run,
        since: pendingSince({
          run,
          saved: previous?.find(saved => saved.id === run.id),
          at,
        }),
      }))
    }

    const sameChecks = !checks || link.checks === checks.summary
    const known = sameUrl && link.state === observedState && sameChecks
      && link.comments === status.comments && link.draft === status.draft
      && link.conflicts === conflicts && link.changesRequested?.join() === changesRequested?.join()
      && link.reviewedReviewCount === reviewedReviewCount
      && (status.title === undefined || link.title === status.title)
      && sameOutcome && !mergeFailed && !link.unread && pendingStateUnchanged
      && link.checksHead === checksHead && link.cancelledRun === cancelledRun
      && Boolean(link.checksVerificationUnavailable) === !checks
      && (!checks || Boolean(link.workflowTimingUnavailable) === workflowTimingUnavailable)
      && JSON.stringify(link.pendingWorkflows) === JSON.stringify(workflowsFor({ current: link }))

    if (known) {
      continue
    }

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

        const sameHead = current.checksHead === checksHead
        let pendingChecksSince = current.pendingChecksSince
        let timingUnavailable = current.workflowTimingUnavailable

        if (checks) {
          const firstPendingAt = sameHead ? current.pendingChecksSince ?? at : at
          pendingChecksSince = checksPending ? firstPendingAt : undefined
          timingUnavailable = workflowTimingUnavailable || undefined
        }

        let observedLink: Link = {
          ...current,
          url: status.url ?? current.url,
          state: observedState,
          checks: checks?.summary ?? current.checks,
          pendingChecksSince,
          checksHead: checks ? checksHead : current.checksHead,
          cancelledRun,
          checksVerificationUnavailable: checks ? undefined : true,
          pendingWorkflows: workflowsFor({ current }),
          workflowTimingUnavailable: timingUnavailable,
          comments: status.comments,
          draft: status.draft,
          checkedAt: at,
          unread: undefined,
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
          canonical: true,
          meta: {
            actor: 'othrys',
            at,
          },
        })

        if (!('event' in decision)) {
          return undefined
        }

        writer.append({ event: decision.event })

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
        url: recorded.observed.url,
        proof: {
          head: outcome.head,
          commit: outcome.commit,
          confirmedAt: at,
        },
      })

      if (recorded.link.mergeAttempt?.by === OTHRYS_ACTOR) {
        await announceAutoMerge({
          titanId,
          task: card.id,
          url: recorded.link.url,
        })
      }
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
