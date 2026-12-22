import { ownerActor } from '#core/actors.ts'
import { applyDecision } from '#core/decision.ts'
import { loadTitan } from '#core/store.ts'
import { withWriter, type Writer } from '#core/writer.ts'
import type { TitanState } from '#core/model.ts'
import { titanEvent } from '#titan/titan.ts'
import { TITAN_CARD } from '#titan/identity.ts'
import { withAccount, titanCandidate } from '#titan/agent-choice.ts'
import { observeAccountQuota } from './account-waits.ts'
import { effectiveDispatch } from './dispatch-config.ts'
import { accountWait, quotaReason, quotaWaitId, type AccountWait } from './quota-state.ts'
import type { HostedQuota } from './provider.ts'
import { cardStatus } from '#tasks/card-status.ts'
import { serverCommandText } from '#upgrade/model.ts'

export function recordQuotaWaitingInput({
  writer,
  task,
  account,
  jobs = [],
  wait = accountWait({
    waits: loadTitan({ titanId: writer.state.config!.id }).state.accountWaits,
    account,
  }),
}: {
  writer: Writer
  task: string
  account?: string
  jobs?: string[]
  // The wait a refusal just saved: a fresh reading may clear it before this write runs, and the refused work must still resume.
  wait?: AccountWait
}): void {
  const card = writer.state.cards[task]

  if (!account || !wait || !card && task !== TITAN_CARD) {
    return
  }

  const id = quotaWaitId({
    account,
    wait,
  })

  if (task === TITAN_CARD) {
    for (const message of writer.state.titanMessages ?? []) {
      if (message.action !== 'send' || message.received || message.stopped || message.toOwner
        || message.failure || !ownerActor({ actor: message.actor }) || message.quotaWaiting
        || serverCommandText({ text: message.text })) {
        continue
      }

      applyDecision({
        writer,
        decision: titanEvent({
          state: writer.state,
          cardId: TITAN_CARD,
          meta: {
            actor: 'othrys',
            at: new Date().toISOString(),
          },
          change: {
            type: 'titan.input',
            data: {
              message: message.id,
              state: 'quota-waiting',
            },
          },
        }),
      })
    }
  }

  if (!card) {
    return
  }

  const previous = card.interruptedWork

  if (previous && (previous.id === id || !previous.id.startsWith('quota:'))) {
    return
  }

  applyDecision({
    writer,
    decision: titanEvent({
      state: writer.state,
      cardId: task,
      meta: {
        actor: 'othrys',
        at: new Date().toISOString(),
      },
      change: {
        type: 'task.pause-interrupted',
        data: {
          pause: id,
          jobs: [
            ...new Set([
              ...previous?.jobs ?? [],
              ...jobs,
            ]),
          ],
        },
      },
    }),
  })
}

export async function recordQuotaObservation({
  titanId,
  task,
  account,
  quota,
  jobs = [],
}: {
  titanId: string
  task?: string
  account?: string
  quota: HostedQuota
  jobs?: string[]
}): Promise<void> {
  if (!account) {
    return
  }

  const wait = observeAccountQuota({
    account,
    quota,
  })

  if (wait && task) {
    await withWriter({
      titanId,
      fn: ({ writer }) => {
        recordQuotaWaitingInput({
          writer,
          account,
          task,
          jobs,
          wait,
        })
        const titanAccount = withAccount({
          agent: titanCandidate({
            state: writer.state,
            dispatch: effectiveDispatch().dispatch,
          }),
        }).account

        if (task !== TITAN_CARD && titanAccount === account) {
          recordQuotaWaitingInput({
            writer,
            account,
            task: TITAN_CARD,
            wait,
          })
        }
      },
    })
  }
}

function quotaNotices({ state }: { state: TitanState }) {
  const candidate = withAccount({
    agent: titanCandidate({
      state,
      dispatch: effectiveDispatch().dispatch,
    }),
  })

  return Object.entries(state.accountWaits ?? {}).flatMap(([
    account,
    wait,
  ]) => {
    const reason = quotaReason({
      account,
      wait,
      provider: state.accountProviders?.[account],
    })
    const episode = quotaWaitId({
      account,
      wait,
    })
    const notices: {
      id: string
      text: string
      quotaAccount?: string
    }[] = []

    if (candidate.account === account && state.eventIds[`${episode}:notice`] === undefined) {
      const resume = wait.until ? ". I'll resume then." : '.'
      notices.push({
        id: `${episode}:notice`,
        text: `${reason}${resume} To continue now, switch my agent below.`,
      })
    }

    const cards = Object.values(state.cards).filter(card => card.id !== TITAN_CARD && !card.hidden
      && card.agent?.account === account && cardStatus({
      card,
      cards: state.cards,
      sessions: state.sessions,
    }).kind !== 'done')

    if (cards.length && state.eventIds[`${episode}:workers`] === undefined) {
      notices.push({
        id: `${episode}:workers`,
        text: `${reason}. Waiting cards: ${cards.map(card => `${card.id} (${card.title})`).join(', ')}.`,
        quotaAccount: account,
      })
    }

    return notices
  })
}

const resolvedQuotaNotes = ({ state }: { state: TitanState }) =>
  (state.contextNotes ?? []).filter(note => note.quotaAccount
    && !accountWait({
      waits: state.accountWaits,
      account: note.quotaAccount,
    }))

export const quotaNoticesPending = ({ state }: { state: TitanState }) =>
  quotaNotices({ state }).length > 0 || resolvedQuotaNotes({ state }).length > 0

export function recordQuotaNotices({ writer }: { writer: Writer }): void {
  const resolved = resolvedQuotaNotes({ state: writer.state }).map(note => note.id)

  if (resolved.length) {
    applyDecision({
      writer,
      decision: titanEvent({
        state: writer.state,
        cardId: TITAN_CARD,
        meta: {
          actor: 'othrys',
          at: new Date().toISOString(),
        },
        change: {
          type: 'titan.processed',
          data: { ids: resolved },
        },
      }),
    })
  }

  for (const notice of quotaNotices({ state: writer.state })) {
    applyDecision({
      writer,
      decision: titanEvent({
        state: writer.state,
        cardId: TITAN_CARD,
        meta: {
          actor: 'othrys',
          at: new Date().toISOString(),
          id: notice.id,
        },
        change: {
          type: 'titan.message',
          data: {
            action: 'worker',
            kind: 'divider',
            text: notice.text,
            quotaAccount: notice.quotaAccount,
            titan: writer.state.config!.titan.id,
          },
        },
      }),
    })
  }
}
