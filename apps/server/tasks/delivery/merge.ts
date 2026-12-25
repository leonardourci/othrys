import { inform } from '#core/command-notices.ts'
import { commit, required, type Output } from '#core/cli-support.ts'
import type { Meta } from '#core/command-meta.ts'
import { findCard } from '#tasks/push-rules.ts'
import { decideLink } from './links.ts'
import { OTHRYS_ACTOR, TITAN_ACTOR, ownerActor } from '#core/actors.ts'
import { TitanError } from '#store/errors.ts'
import { checksCancelled, completedOutcome, ranChecks, type Link } from './model.ts'
import { pullRequestMergeEvidence, pullRequestMergeOutcome, type MergeEvidence } from '#github/merge-evidence.ts'
import { githubRefused } from '#github/api.ts'
import { MergeRejectedError, markPullRequestReady, mergePullRequest, pullRequestStatus, type PullRequestStatus } from '#github/pull-request.ts'
import { loadTitan } from '#core/store.ts'
import { withWriter } from '#core/writer.ts'
import { attemptFailed, mergeObservation, requestOverAt, type MergeAttempt } from './merge-observation.ts'
import { refreshConfirmedProject } from '#projects/refresh-confirmed.ts'
import { taskLanding } from './rule.ts'
import { mergeBranch } from './branch-merge.ts'
import { announceAutoMerge } from './announce-auto-merge.ts'
import { dateMergeNote, type DatedNote } from '#changelog/merge-date.ts'
import { todayUtc } from '#changelog/notes.ts'
import { setTimeout as sleep } from 'node:timers/promises'

const MERGE_ERROR_TAIL_CHARS = 300
const SHORT_SHA = 7
const CHECK_RUNNING = /^(?:check still running|commit status still pending)/
const STILL_RUNNING = new RegExp(`${CHECK_RUNNING.source}|^missing required check`)
let checksTiming = {
  delay: 10_000,
  limit: 5 * 60_000,
}

export function setMergeChecksTiming({
  delay,
  limit,
}: {
  delay: number
  limit: number
}): void {
  checksTiming = {
    delay,
    limit,
  }
}

function refuse({
  message,
  code = 'CONFLICT',
}: {
  message: string
  code?: string
}): never {
  throw new TitanError({
    message,
    code,
  })
}

function pullRequest({
  links,
  url,
}: {
  links: Link[]
  url?: string
}): Link {
  const open = links.filter(l => l.kind === 'github_pr' && l.state !== 'merged' && l.state !== 'closed')
  const chosen = url === undefined ? open : open.filter(l => l.url === url)

  if (chosen.length === 0) {
    refuse({
      message: url === undefined ? 'the task has no open linked pull request' : `the task has no open linked pull request ${url}`,
      code: 'NOT_FOUND',
    })
  }

  if (chosen.length > 1) {
    refuse({ message: 'the task links several open pull requests; name one with --url' })
  }

  return chosen[0]!
}

function failureReason({ error }: { error: unknown }): string {
  const stdout = (error as { stdout?: unknown }).stdout

  return /^error: (.+)$/m.exec(typeof stdout === 'string' ? stdout : '')?.[1] ?? (error as Error).message
}

async function dateNote({
  url,
  today,
}: {
  url: string
  today: string
}): Promise<DatedNote | undefined> {
  try {
    return await dateMergeNote({
      url,
      today,
    })
  } catch (error) {
    refuse({
      message: `could not date the note: ${failureReason({ error })}; the pull request is still open`,
      code: 'MERGE_FAILED',
    })
  }
}

async function datedHeadEvidence({
  url,
  commit,
  hadChecks,
  delay,
  limit,
}: {
  url: string
  commit: string
  hadChecks: boolean
  delay: number
  limit: number
}): Promise<MergeEvidence> {
  const dated = `dated the note in ${commit.slice(
    0,
    SHORT_SHA,
  )}`
  const deadline = performance.now() + limit

  for (;;) {
    let evidence: MergeEvidence

    try {
      evidence = await pullRequestMergeEvidence({ url })
    } catch (error) {
      refuse({
        message: `${dated}; its checks are unreadable: ${failureReason({ error })}; the pull request is still open`,
        code: 'UNAVAILABLE',
      })
    }

    const pushed = evidence.head === commit
    const registered = !hadChecks || evidence.reportedChecks > 0
    const running = !pushed || !registered
      || evidence.problems.some(problem => STILL_RUNNING.test(problem))

    if (!running && !evidence.problems.length) {
      return evidence
    }

    if (!running) {
      refuse({
        message: `${dated}; its checks did not pass (${evidence.problems.join('; ')}); the pull request is still open`,
        code: 'MERGE_FAILED',
      })
    }

    if (performance.now() >= deadline) {
      refuse({
        message: `${dated}; its checks are still running, run task merge again`,
        code: 'MERGE_FAILED',
      })
    }

    await sleep(delay)
  }
}

async function evidenceOnceChecksEnd({
  url,
  readEvidence,
  delay,
  limit,
}: {
  url: string
  readEvidence: typeof pullRequestMergeEvidence
  delay: number
  limit: number
}): Promise<MergeEvidence> {
  const deadline = performance.now() + limit

  for (;;) {
    let evidence: MergeEvidence

    try {
      evidence = await readEvidence({ url })
    } catch (error) {
      refuse({
        message: `merge evidence unreadable: ${(error as Error).message}; the pull request is still open`,
        code: 'UNAVAILABLE',
      })
    }

    const running = evidence.problems.some(problem => CHECK_RUNNING.test(problem))

    if (!running || performance.now() >= deadline) {
      return evidence
    }

    await sleep(delay)
  }
}

async function readyDraft({ status }: { status: PullRequestStatus }): Promise<void> {
  if (!status.id) {
    refuse({
      message: 'could not mark the draft ready for review: GitHub gave no ID for it; the pull request is still open',
      code: 'MERGE_FAILED',
    })
  }

  try {
    await markPullRequestReady({ id: status.id })
  } catch (error) {
    refuse({
      message: `could not mark the draft ready for review: ${(error as Error).message}; the pull request is still open`,
      code: 'MERGE_FAILED',
    })
  }

  status.draft = false
}

function refuseUnexpectedBase({
  status,
  expected,
  into,
}: {
  status: PullRequestStatus
  expected?: string
  into?: string
}): void {
  const base = status.mergeability?.base
  const wanted = into ?? expected

  if (base && wanted && base !== wanted) {
    refuse({ message: `not merged: the pull request goes into ${base}, not ${wanted}; change its base on GitHub, or pass --into ${base} to merge it there` })
  }
}

function nextForUnconfirmed({ attempt }: { attempt: MergeAttempt }): string {
  const time = new Date(requestOverAt({ attempt })).toISOString()
    .slice(
      11,
      19,
    )

  return `the request may still go through, so Othrys keeps reading the pull request; if it is still open at ${time} UTC, task merge submits it again`
}

function mergeNotices({ status }: { status: PullRequestStatus }): void {
  const reasons: string[] = []

  if (status.state === 'closed') {
    reasons.push('Pull request is closed')
  }

  if (status.draft) {
    reasons.push('Pull request is a draft')
  }

  if (status.checks.failed > 0) {
    reasons.push(`Checks are red: ${status.checks.summary}`)
  }

  if (checksCancelled({ checks: status.checks.summary })) {
    reasons.push(`Checks were cancelled: ${status.checks.summary}`)
  }

  if (status.checks.pending > 0) {
    reasons.push(`Checks are running: ${status.checks.summary}`)
  }

  for (const reason of reasons) {
    inform({
      reason,
      clear: 'Review the pull request facts on the task in the UI.',
    })
  }
}

export async function mergeCommand({
  titanId,
  ref,
  url,
  into,
  meta,
  readStatus = pullRequestStatus,
  merge = mergePullRequest,
  readEvidence = pullRequestMergeEvidence,
  readOutcome = pullRequestMergeOutcome,
  checksDelay = checksTiming.delay,
  checksLimit = checksTiming.limit,
  today = todayUtc,
}: {
  titanId: string
  ref?: string
  url?: string
  into?: string
  meta: Meta
  readStatus?: typeof pullRequestStatus
  merge?: typeof mergePullRequest
  readEvidence?: typeof pullRequestMergeEvidence
  readOutcome?: typeof pullRequestMergeOutcome
  checksDelay?: number
  checksLimit?: number
  today?: () => string
}): Promise<Output> {
  const state = loadTitan({ titanId }).state
  const card = findCard({
    state,
    ref: required({
      value: ref,
      what: 'task id',
    }),
  })
  const rule = taskLanding({
    state,
    card,
  })

  if (rule?.landing === 'branch' && url === undefined) {
    return await mergeBranch({
      titanId,
      card,
      meta,
    })
  }

  const owner = ownerActor({ actor: meta.actor })

  if (!owner && meta.actor !== TITAN_ACTOR && meta.actor !== OTHRYS_ACTOR) {
    inform({
      task: card.id,
      reason: 'Merge requested by a worker',
      clear: `Review the merge setting on task ${card.id} in the UI.`,
    })
  }

  const link = pullRequest({
    links: card.links,
    url,
  })

  let status

  try {
    status = await readStatus({ url: link.url })
  } catch (error) {
    if (!githubRefused({ error })) {
      throw error
    }

    refuse({
      message: `${(error as Error).message}; the pull request is still open`,
      code: 'UNAVAILABLE',
    })
  }

  if (!status) {
    refuse({
      message: `Othrys could not read ${link.url}`,
      code: 'UNAVAILABLE',
    })
  }

  const earlier = link.mergeAttempt
  const earlierOutcome = earlier && await readOutcome({ url: link.url })
  const waitsForEarlier = earlier && earlierOutcome && !attemptFailed({
    attempt: earlier,
    outcome: earlierOutcome,
    at: new Date().toISOString(),
  })
  let attempt = waitsForEarlier ? earlier : undefined

  if (status.state !== 'merged' && !waitsForEarlier) {
    const ownerOrTitan = owner || meta.actor === TITAN_ACTOR

    if (ownerOrTitan) {
      refuseUnexpectedBase({
        status,
        expected: card.copy?.base ?? status.defaultBranch,
        into,
      })
    }

    if (ownerOrTitan && status.draft && status.state === 'open') {
      await readyDraft({ status })
    }

    mergeNotices({ status })
    const day = today()
    const dated = await dateNote({
      url: link.url,
      today: day,
    })
    let evidence

    const hadChecks = status.checks.pending > 0 || ranChecks({ checks: status.checks.summary })

    if (dated) {
      evidence = await datedHeadEvidence({
        url: link.url,
        commit: dated.commit,
        hadChecks,
        delay: checksDelay,
        limit: checksLimit,
      })
      const mergeDay = today()

      if (mergeDay !== day) {
        const redated = await dateNote({
          url: link.url,
          today: mergeDay,
        })

        if (redated) {
          evidence = await datedHeadEvidence({
            url: link.url,
            commit: redated.commit,
            hadChecks: evidence.reportedChecks > 0,
            delay: checksDelay,
            limit: checksLimit,
          })
        }
      }
    } else {
      evidence = await evidenceOnceChecksEnd({
        url: link.url,
        readEvidence,
        delay: checksDelay,
        limit: checksLimit,
      })
    }

    if (evidence.problems.length) {
      inform({
        task: card.id,
        reason: evidence.problems.join('; '),
        clear: `Review the merge evidence on task ${card.id} in the UI.`,
      })
    }

    const {
      head,
      problems,
    } = evidence
    const claimed = await withWriter({
      titanId,
      fn: ({ writer }) => {
        const currentCard = writer.state.cards[card.id]
        const current = currentCard?.links.find(current => current.url === link.url)
        const currentRule = currentCard && taskLanding({
          state: writer.state,
          card: currentCard,
        })

        if (meta.actor === OTHRYS_ACTOR) {
          if (!currentCard || completedOutcome({ outcome: currentCard.outcome })) {
            throw new TitanError({
              code: 'CONFLICT',
              message: 'This task is no longer open for automatic pull request merging',
            })
          }

          if (currentRule?.merge !== 'auto' || currentRule.landing !== 'pr') {
            throw new TitanError({
              code: 'CONFLICT',
              message: 'This task no longer uses automatic pull request merging',
            })
          }
        }

        if (!current || current.state === 'closed') {
          refuse({ message: 'the linked pull request was removed or closed' })
        }

        const anotherAttempt = current.mergeAttempt
          && current.mergeAttempt.requestedAt !== earlier?.requestedAt

        if (anotherAttempt || current.state === 'merged') {
          return undefined
        }

        const claim: MergeAttempt = {
          outcome: 'unknown',
          head,
          requestedAt: new Date().toISOString(),
          by: meta.actor,
          detail: 'merge requested; awaiting GitHub confirmation',
        }
        const retried = meta.id !== undefined && Object.hasOwn(
          writer.state.eventIds,
          meta.id,
        )

        const decision = decideLink({
          state: writer.state,
          ref: card.id,
          url: link.url,
          link: {
            ...current,
            mergeAttempt: claim,
          },
          meta: retried ? {
            ...meta,
            id: `${meta.id}:${claim.requestedAt}`,
          } : meta,
        })

        if (!('event' in decision)) {
          return undefined
        }

        writer.append({ event: decision.event })

        return claim
      },
    })

    if (claimed) {
      attempt = claimed

      try {
        await merge({
          url: link.url,
          head,
        })
      } catch (error) {
        if (error instanceof MergeRejectedError) {
          const rejectedMeta = {
            ...meta,
            id: meta.id ? `${meta.id}:rejected:${claimed.requestedAt}` : undefined,
          }
          await commit({
            titanId,
            meta: rejectedMeta,
            intent: {
              type: 'card.linked',
              card: card.id,
            },
            decide: ({ state }) => {
              const current = state.cards[card.id]?.links.find(current => current.url === link.url)

              if (!current || current.mergeAttempt?.requestedAt !== claimed.requestedAt) {
                return { skipped: 'unchanged' }
              }

              return decideLink({
                state,
                ref: card.id,
                url: link.url,
                link: {
                  ...current,
                  mergeAttempt: undefined,
                },
                meta: rejectedMeta,
              })
            },
          })
          refuse({
            message: [
              `GitHub rejected the merge: ${(error as Error).message.trim().slice(-MERGE_ERROR_TAIL_CHARS)}`,
              ...problems,
            ].join('; '),
            code: 'MERGE_FAILED',
          })
        }

        refuse({
          message: `GitHub did not confirm the merge of ${link.url}: ${(error as Error).message.trim().slice(-MERGE_ERROR_TAIL_CHARS)}; ${nextForUnconfirmed({ attempt: claimed })}`,
          code: 'MERGE_FAILED',
        })
      }
    }
  }

  const outcome = waitsForEarlier ? earlierOutcome : await readOutcome({ url: link.url })
  const at = new Date().toISOString()
  const receipt = await commit({
    titanId,
    meta,
    intent: {
      type: 'card.linked',
      card: card.id,
    },
    decide: ({ state }) => {
      const current = state.cards[card.id]?.links.find(current => current.url === link.url)

      if (!current || current.state === 'merged') {
        return { skipped: 'unchanged' }
      }

      return decideLink({
        state,
        ref: card.id,
        url: link.url,
        link: mergeObservation({
          link: {
            ...current,
            checks: status.checks.summary,
            checkedAt: at,
          },
          outcome,
          at,
        }),
        meta: {
          ...meta,
          at,
        },
      })
    },
  })

  if (outcome.outcome === 'merged') {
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

    if (attempt?.by === OTHRYS_ACTOR) {
      await announceAutoMerge({
        titanId,
        task: card.id,
        url: link.url,
      })
    }
  }

  if (outcome.outcome === 'merged') {
    return {
      ...receipt,
      merge: outcome.outcome,
      url: link.url,
      head: outcome.head,
      commit: outcome.commit,
    }
  }

  return {
    ...receipt,
    merge: outcome.outcome,
    url: link.url,
    detail: attempt && outcome.outcome === 'unknown'
      ? `${outcome.detail}; ${nextForUnconfirmed({ attempt })}`
      : outcome.detail,
  }
}
