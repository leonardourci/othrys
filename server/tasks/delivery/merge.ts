import { inform } from '#core/command-notices.ts'
import { canonicalMergeQuestion, mergeApproval } from './merge-questions.ts'
import { commit, required, type Output } from '#core/cli-support.ts'
import type { TitanState } from '#core/model.ts'
import type { Card } from '#tasks/model.ts'
import type { Meta } from '#core/command-meta.ts'
import { findCard } from '#tasks/push-rules.ts'
import { decideLink } from './links.ts'
import { OTHRYS_ACTOR, TITAN_ACTOR, ownerActor } from '#core/actors.ts'
import { TitanError } from '#store/errors.ts'
import { completedOutcome, type Link } from './model.ts'
import { pullRequestMergeEvidence, pullRequestMergeOutcome } from '#integrations/github/merge-evidence.ts'
import { MergeRejectedError, mergePullRequest, pullRequestStatus, type PullRequestStatus } from '#integrations/github/pull-request.ts'
import { loadTitan } from '#core/store.ts'
import { withWriter } from '#core/writer.ts'
import { mergeObservation } from './merge-observation.ts'
import { refreshConfirmedProject } from '#projects/refresh-confirmed.ts'
import { taskLanding } from './rule.ts'
import { mergeBranch } from './branch-merge.ts'

// gh-axi's last lines say why a merge failed; the rest is its usage noise.
const MERGE_ERROR_TAIL_CHARS = 300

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

function approvedMerge({
  state,
  card,
  url,
  fromMessage,
}: {
  state: TitanState
  card: Card
  url: string
  fromMessage?: string
}): boolean {
  if (fromMessage === undefined) {
    return !!mergeApproval({
      state,
      card,
      url,
    })
  }

  const source = state.titanMessages?.find(message => message.id === fromMessage)

  if (!source) {
    refuse({
      message: 'Owner message not found',
      code: 'NOT_FOUND',
    })
  }

  if (source.action !== 'send' || !ownerActor({ actor: source.actor })) {
    refuse({
      message: 'Merge approval requires an owner message',
      code: 'FORBIDDEN',
    })
  }

  const question = canonicalMergeQuestion({
    state,
    card,
    url,
  })?.ask
  const decisionAt = question && (question.closed?.at ?? question.answeredAt ?? question.reaskedAt)
  const superseded = decisionAt && Date.parse(decisionAt) > Date.parse(source.at)

  return !superseded || !!mergeApproval({
    state,
    card,
    url,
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
  fromMessage,
  meta,
  readStatus = pullRequestStatus,
  merge = mergePullRequest,
  readEvidence = pullRequestMergeEvidence,
  readOutcome = pullRequestMergeOutcome,
}: {
  titanId: string
  ref?: string
  url?: string
  fromMessage?: string
  meta: Meta
  readStatus?: typeof pullRequestStatus
  merge?: typeof mergePullRequest
  readEvidence?: typeof pullRequestMergeEvidence
  readOutcome?: typeof pullRequestMergeOutcome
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
      fromMessage,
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

  const answeredApproval = !!mergeApproval({
    state,
    card,
    url: link.url,
  })
  const approved = approvedMerge({
    state,
    card,
    url: link.url,
    fromMessage,
  })

  if (!owner && (rule?.merge ?? 'owner') === 'owner' && !approved) {
    inform({
      task: card.id,
      reason: 'Merge requested while the landing rule defaults to the owner',
      clear: `Review the merge setting on task ${card.id} in the UI.`,
    })
  }

  const status = await readStatus({ url: link.url })

  if (!status) {
    refuse({
      message: `gh-axi could not read ${link.url}`,
      code: 'UNAVAILABLE',
    })
  }

  let attempt = link.mergeAttempt

  if (status.state !== 'merged' && !attempt) {
    mergeNotices({ status })
    let evidence

    try {
      evidence = await readEvidence({ url: link.url })
    } catch (error) {
      refuse({
        message: `merge evidence unreadable: ${(error as Error).message}`,
        code: 'UNAVAILABLE',
      })
    }

    if (evidence.problems.length) {
      inform({
        task: card.id,
        reason: evidence.problems.join('; '),
        clear: `Review the merge evidence on task ${card.id} in the UI.`,
      })
    }

    attempt = {
      outcome: 'unknown',
      head: evidence.head,
      requestedAt: meta.at,
      by: meta.actor,
      detail: 'merge requested; awaiting GitHub confirmation',
    }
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

        if (currentCard && !owner && (currentRule?.merge ?? 'owner') === 'owner' && approved) {
          const currentApproved = approvedMerge({
            state: writer.state,
            card: currentCard,
            url: link.url,
            fromMessage,
          })
          const answerWithdrawn = answeredApproval && !mergeApproval({
            state: writer.state,
            card: currentCard,
            url: link.url,
          })

          if (!currentApproved || answerWithdrawn) {
            refuse({ message: 'Merge approval changed before the merge attempt' })
          }
        }

        if (!current || current.state === 'closed') {
          refuse({ message: 'the linked pull request was removed or closed' })
        }

        if (current.mergeAttempt || current.state === 'merged') {
          return false
        }

        const decision = decideLink({
          state: writer.state,
          ref: card.id,
          url: link.url,
          link: {
            ...current,
            mergeAttempt: attempt,
          },
          meta,
        })

        if (!('event' in decision)) {
          return false
        }

        writer.append({ event: decision.event })

        return true
      },
    })

    if (claimed) {
      try {
        await merge({
          url: link.url,
          head: evidence.head,
        })
      } catch (error) {
        if (error instanceof MergeRejectedError) {
          const rejectedMeta = {
            ...meta,
            id: meta.id ? `${meta.id}:rejected` : undefined,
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

              if (!current || current.mergeAttempt?.requestedAt !== attempt?.requestedAt) {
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
            message: `GitHub rejected the merge: ${(error as Error).message.trim().slice(-MERGE_ERROR_TAIL_CHARS)}`,
            code: 'MERGE_FAILED',
          })
        }

        refuse({
          message: `gh-axi could not merge ${link.url}: ${(error as Error).message.trim().slice(-MERGE_ERROR_TAIL_CHARS)}; confirmation remains pending`,
          code: 'MERGE_FAILED',
        })
      }
    }
  }

  const outcome = await readOutcome({ url: link.url })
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
    detail: outcome.detail,
  }
}
