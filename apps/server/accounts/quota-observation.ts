import { mayRun, stoppedByLimit, titanNeedsAccount, waitsForQuota, workerNeedsAccount, workerWaitsForAccount } from '#pauses/gate.ts'
import { ownerActor } from '#titan/actors.ts'
import { applyDecision } from '#store/decision.ts'
import { withWriter, type Writer } from '#store/writer.ts'
import type { TitanState } from '#store/model.ts'
import type { Card } from '#tasks/model.ts'
import { titanEvent } from '#titan/titan.ts'
import { TITAN_CARD } from '#titan/identity.ts'
import { askAgainAfterStop } from '#memory/inscribe-compact.ts'
import { queuedTitanMessages } from '#messages/queue/state.ts'
import { titanAgent } from '#titan/agent-choice.ts'
import { accountUsers } from './account-users.ts'
import { endAccountTry, observeAccountQuota } from './account-waits.ts'
import type { Candidate } from './dispatch-config.ts'
import { accountWait, quotaReason, quotaWaitId, runsOutNote, quotaResetTime, type AccountWait } from './quota-state.ts'
import type { HostedQuota } from '#agents/provider.ts'
import { cardStatus } from '#tasks/card-status.ts'
import { serverCommandText } from '#upgrade/model.ts'

export const notYetQuotaWaiting = ({
  state,
  inputs,
}: {
  state: TitanState
  inputs: readonly string[]
}) => (state.titanMessages ?? []).filter(message => inputs.includes(message.id)
  && message.action === 'send' && !message.toOwner && ownerActor({ actor: message.actor })
  && !message.received && !message.stopped && !message.failure
  && !waitsForQuota({ message }) && !serverCommandText({ text: message.text }))

// Pass only inputs that were just refused: a missing receipt does not show that a message was never delivered.
export function markQuotaWaiting({
  writer,
  inputs,
}: {
  writer: Writer
  inputs: readonly string[]
}): void {
  const refused = notYetQuotaWaiting({
    state: writer.state,
    inputs,
  })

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

function recordRefusedInput({
  writer,
  task,
  account,
  inputs = [],
  jobs,
  wait,
}: {
  writer: Writer
  task: string
  account: string
  inputs?: readonly string[]
  jobs: string[]
  wait: AccountWait
}): void {
  const card = writer.state.cards[task]
  const id = quotaWaitId({
    account,
    wait,
  })

  if (task === TITAN_CARD) {
    const unsavedCompact = askAgainAfterStop({
      writer,
      at: new Date().toISOString(),
    })
    const unsavedCompacts = unsavedCompact === undefined ? [] : [unsavedCompact]
    markQuotaWaiting({
      writer,
      inputs: [
        ...inputs,
        ...unsavedCompacts,
        ...queuedTitanMessages({ state: writer.state }).map(message => message.id),
      ],
    })
  }

  if (!card) {
    return
  }

  leaveWorkToAccount({
    writer,
    card,
    id,
    jobs,
  })
}

export function leaveWorkToAccount({
  writer,
  card,
  id,
  jobs = [],
}: {
  writer: Writer
  card: Card
  id: string
  jobs?: string[]
}): void {
  const previous = card.interruptedWork
  const paused = !mayRun({
    state: writer.state,
    card,
    account: null,
  })
  const belongsToPause = previous && !stoppedByLimit({ card }) && paused

  if (previous?.id === id || belongsToPause) {
    return
  }

  applyDecision({
    writer,
    decision: titanEvent({
      state: writer.state,
      cardId: card.id,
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

  if (!wait || !task) {
    return
  }

  endAccountTry({
    account,
    titanId,
    task,
  })
  await withWriter({
    titanId,
    fn: ({ writer }) => recordRefusedInput({
      writer,
      account,
      task,
      inputs,
      jobs,
      wait,
    }),
  })
}

export function titanAgentInUse({ state }: { state: TitanState }): Candidate | undefined {
  return titanNeedsAccount({ state }) ? titanAgent({ state }) : undefined
}

function quotaCards({
  state,
  account,
}: {
  state:TitanState
  account:string
}) {
  return Object.values(state.cards).filter(card => card.id !== TITAN_CARD && !card.hidden
    && card.agent?.account === account && workerNeedsAccount({
    card,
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
  const inUse = titanAgentInUse({ state })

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

    const users = quotaCards({
      state,
      account,
    })
    const cards = users.filter(card => workerWaitsForAccount({ card }))
    const selectedWait = inUse?.account === account
      ? accountWait({
        waits:state.accountWaits,
        account,
        model:inUse.model,
      }) : undefined

    if (selectedWait) {
      const selectedEpisode = quotaWaitId({
        account,
        wait:selectedWait,
      })
      const legacyNotice = `quota:${account}:${selectedWait.seenAt}:notice`

      if (state.eventIds[`${selectedEpisode}:notice`] === undefined && state.eventIds[legacyNotice] === undefined) {
        const selectedReason = quotaReason({
          account,
          labels:state.accountLabels,
          wait:selectedWait,
        })
        const usedBy = accountUsers({
          titan: true,
          cards: users,
        })
        notices.push({
          id:`${selectedEpisode}:notice`,
          text:`${selectedReason}${usedBy}. I keep trying, less often as time goes by, and go on once it answers. To continue now, switch my agent below.`,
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
    const existing = state.contextNotes?.find(note =>
      note.quotaAccount === account && !runsOutNote({ note }))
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
  (state.contextNotes ?? []).filter(note => note.quotaAccount && !runsOutNote({ note })
    && (!accountWait({
      waits: state.accountWaits,
      account: note.quotaAccount,
    }) || !quotaCards({
      state,
      account:note.quotaAccount,
    }).some(card => workerWaitsForAccount({ card }))))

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
