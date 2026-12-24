import { mayRun, titanNeedsAccount, workerNeedsAccount } from '#pauses/gate.ts'
import { ownerActor } from '#core/actors.ts'
import { applyDecision } from '#core/decision.ts'
import { loadTitan } from '#core/store.ts'
import { withWriter, type Writer } from '#core/writer.ts'
import type { TitanState } from '#core/model.ts'
import { titanEvent } from '#titan/titan.ts'
import { TITAN_CARD } from '#titan/identity.ts'
import { waitsForQuota } from '#titan/received.ts'
import { queuedTitanMessages } from '#message-queue/state.ts'
import { withAccount, titanCandidate } from '#titan/agent-choice.ts'
import { accountUsers } from './account-users.ts'
import { observeAccountQuota } from './account-waits.ts'
import { effectiveDispatch, type Candidate } from './dispatch-config.ts'
import { accountWait, quotaReason, quotaWaitId, quotaResetTime, type AccountWait } from './quota-state.ts'
import type { HostedQuota } from './provider.ts'
import { cardStatus } from '#tasks/card-status.ts'
import { serverCommandText } from '#upgrade/model.ts'

// Pass only inputs that were just refused: a missing receipt does not show that a message was never delivered.
export function markQuotaWaiting({
  writer,
  inputs,
}: {
  writer: Writer
  inputs: readonly string[]
}): void {
  const refused = (writer.state.titanMessages ?? []).filter(message => inputs.includes(message.id)
    && message.action === 'send' && !message.toOwner && ownerActor({ actor: message.actor })
    && !message.received && !message.stopped && !message.failure
    && !waitsForQuota({ message }) && !serverCommandText({ text: message.text }))

  for (const message of refused) {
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

export function keepProvenQuotaWaits({ writer }: { writer: Writer }): void {
  const { state } = writer
  const lastTurn = state.sessions?.[state.config?.titan.session ?? '']?.titanTurn

  if (!lastTurn) {
    return
  }

  markQuotaWaiting({
    writer,
    inputs: (state.titanMessages ?? []).filter(message => message.quotaWaiting === true
      && state.eventIds[message.id]! > lastTurn.seq).map(message => message.id),
  })
}

export function recordQuotaWaitingInput({
  writer,
  task,
  account,
  inputs = [],
  jobs = [],
  wait: observed,
}: {
  writer: Writer
  task: string
  account?: string
  inputs?: readonly string[]
  jobs?: string[]
  wait?: AccountWait
}): void {
  const state = loadTitan({ titanId: writer.state.config!.id }).state
  const card = writer.state.cards[task]
  const model = task === TITAN_CARD ? titanCandidate({
    state,
    dispatch: effectiveDispatch().dispatch,
  }).model ?? card?.settings?.model : card?.settings?.model
  const wait = observed ?? accountWait({
    waits: state.accountWaits,
    account,
    model,
  })

  if (!account || !wait || !card && task !== TITAN_CARD) {
    return
  }

  const id = quotaWaitId({
    account,
    wait,
  })

  if (task === TITAN_CARD) {
    markQuotaWaiting({
      writer,
      inputs: [
        ...inputs,
        ...queuedTitanMessages({ state: writer.state }).map(message => message.id),
      ],
    })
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
  inputs,
  jobs = [],
}: {
  titanId: string
  task?: string
  account?: string
  quota: HostedQuota
  inputs?: readonly string[]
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
          inputs,
          jobs,
          wait,
        })
        const titanAccount = withAccount({
          state: writer.state,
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

export function titanAgentInUse({ state }: { state: TitanState }): Candidate | undefined {
  if (!titanNeedsAccount({ state })) {
    return undefined
  }

  return withAccount({
    state,
    agent: titanCandidate({
      state,
      dispatch: effectiveDispatch().dispatch,
    }),
  })
}

function waitingQuotaCards({
  state,
  account,
}: {
  state:TitanState
  account:string
}) {
  return Object.values(state.cards).filter(card => card.id !== TITAN_CARD && !card.hidden
    && card.agent?.account === account && workerNeedsAccount({
    card,
    cards: state.cards,
    sessions: state.sessions,
  }) && mayRun({
    state,
    card,
    account:null,
  }) && accountWait({
    waits:state.accountWaits,
    account,
    model:card.settings?.model,
  })
    && cardStatus({
      card,
      cards:state.cards,
      sessions:state.sessions,
    }).kind !== 'done')
}

function quotaNotices({ state }: { state: TitanState }) {
  const titanAgent = titanAgentInUse({ state })

  return Object.entries(state.accountWaits ?? {}).flatMap(([
    account,
    wait,
  ]) => {
    const reason = quotaReason({
      account,
      labels: state.accountLabels,
      wait,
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

    const cards = waitingQuotaCards({
      state,
      account,
    })
    const selectedWait = titanAgent?.account === account
      ? accountWait({
        waits:state.accountWaits,
        account,
        model:titanAgent.model,
      }) : undefined

    if (selectedWait) {
      const selectedEpisode = quotaWaitId({
        account,
        wait:selectedWait,
      })
      const legacyNotice = `quota:${account}:${selectedWait.seenAt}:notice`

      if (state.eventIds[`${selectedEpisode}:notice`] === undefined && state.eventIds[legacyNotice] === undefined) {
        const resume = selectedWait.until ? ". I'll resume then." : '.'
        const selectedReason = quotaReason({
          account,
          labels:state.accountLabels,
          wait:selectedWait,
        })
        const users = accountUsers({
          titan: true,
          cards,
        })
        notices.push({
          id:`${selectedEpisode}:notice`,
          text:`${selectedReason}${users}${resume} To continue now, switch my agent below.`,
        })
      }
    }

    const descriptions = cards.map(card => {
      const held = accountWait({
        waits:state.accountWaits,
        account,
        model:card.settings?.model,
      })!
      const reset = held.until && held.until !== wait.until ? ` until ${quotaResetTime({at:held.until})}` : ''

      return `${card.id} (${card.title})${reset}`
    })
    const text = `${reason}. Waiting cards: ${descriptions.join(', ')}.`
    const existing = state.contextNotes?.find(note => note.quotaAccount === account)
    const newEpisode = state.eventIds[`${episode}:workers`] === undefined
    const changed = existing && existing.text !== text

    if (cards.length && (changed || !existing && newEpisode)) {
      notices.push({
        id:changed ? `${episode}:workers:${state.seq}` : `${episode}:workers`,
        text,
        quotaAccount:account,
      })
    }

    return notices
  })
}

const resolvedQuotaNotes = ({ state }: { state: TitanState }) =>
  (state.contextNotes ?? []).filter(note => note.quotaAccount
    && (!accountWait({
      waits: state.accountWaits,
      account: note.quotaAccount,
    }) || !waitingQuotaCards({
      state,
      account:note.quotaAccount,
    }).length))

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
