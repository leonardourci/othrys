import { useEffect, useLayoutEffect, useMemo, useSyncExternalStore } from 'react'
import type { AgentConfig } from '#workers/model.ts'
import { queuedAgentLabel } from '#agents/providers.ts'
import { useModelNames } from '#web-accounts/model-names.ts'
import { TITAN_CARD } from '#titan/identity.ts'
import type { Command } from '#web-connection/connection.ts'
import { receiptFailure } from '#web-connection/receipt.ts'
import { stored, save } from '#web-connection/connection-storage.ts'
import { CommandFailure, createPendingResource, type PendingIntent } from '#web-shared/pending-intents.ts'
import type { ChatEntry } from './messages.tsx'
import { waitsInQueue } from './composer-queue.tsx'
import { queueCommand, removeMessage, removableMessage } from './message-queue.ts'
import type { ChatDrafts } from './chat-drafts.ts'
import { sendChatMessage } from './chat-send.ts'
import { TITAN_SEND_SETTLED, readUnsent, removeUnsent } from './outbox.ts'

type OutgoingMessage = ChatEntry & {
  targetAgent?: AgentConfig
  outside?: boolean
  toTitan?: boolean
  queued?: boolean
  previousReceiptRevision?: string
}

type SavedMessage = Pick<OutgoingMessage, 'id' | 'text' | 'at' | 'targetAgent' | 'outside' | 'toTitan' | 'queued' | 'previousReceiptRevision'> & {
  error?: string
  accepted?: boolean
  failureCode?: string
}

function awaitsRecordedReceipt({ intent }: { intent?: PendingIntent<OutgoingMessage> }) {
  return intent?.stage === 'accepted'
    || intent?.stage === 'refused' && intent.error?.code === 'START_FAILED'
}

const EMPTY_ENTRIES: ChatEntry[] = []
const deliveries = new Map<string, ReturnType<typeof createDelivery>>()

function messageDeliveryKey({
  titanId,
  card,
}: {
  titanId: string
  card: string
}) {
  const installation = document.querySelector<HTMLMetaElement>('meta[name=othrys-installation]')?.content

  return `${location.origin}:${installation}:${titanId}:${card}`
}

export function sendTaskStart({
  command,
  card,
  text,
  id,
  agent,
}: {
  command: Command
  card: string
  text: string
  id: string
  agent: AgentConfig
}) {
  return sendChatMessage({
    command,
    card,
    text,
    id,
    agent,
  })
}

function represents({
  entry,
  id,
}: {
  entry: ChatEntry
  id: string
}) {
  return entry.id === id || entry.reference === id || entry.replyId === id || entry.messageId === id
}

function createDelivery({
  key,
  card,
}: {
  key: string
  card: string
}) {
  const resource = createPendingResource<ChatEntry[], OutgoingMessage>({
    scope: key,
    confirmed: [],
    retainRefused: true,
    adapter: {
      project: ({
        state,
        patch,
      }) => [
        ...state,
        patch,
      ],
      represented: ({
        state,
        intent,
      }) => state.some(entry => entry.receipt !== 'failed' && represents({
        entry,
        id: intent.id,
      })),
    },
  })

  const restore = ({ message }: { message: SavedMessage }) => {
    if (resource.snapshot().intents.some(intent => intent.id === message.id)) {
      return
    }

    resource.enqueue({
      id: message.id,
      targets: [card],
      delivery: 'idempotent',
      patch: {
        ...message,
        replyId: message.id,
        role: 'user',
        kind: 'message',
        receipt: 'queued',
      },
    })
    const error = new CommandFailure({
      message: message.error ?? 'Checking…',
      code: message.failureCode ?? 'RESTORED',
      outcome: message.error ? 'refused' : 'unknown',
    })

    if (message.error) {
      resource.refuse({
        id: message.id,
        error,
      })
    } else if (message.accepted) {
      resource.accept({ id: message.id })
    } else {
      resource.unknown({
        id: message.id,
        error,
      })
    }
  }

  for (const message of stored<SavedMessage[]>({
    key: `${key}:pending`,
    fallback: [],
  })) {
    restore({ message })
  }

  resource.subscribe(() => save({
    key: `${key}:pending`,
    value: resource.snapshot().intents.filter(intent => intent.stage !== 'confirmed').map(intent => ({
      id: intent.id,
      text: intent.patch.text,
      at: intent.patch.at,
      targetAgent: intent.patch.targetAgent,
      outside: intent.patch.outside,
      toTitan: intent.patch.toTitan,
      queued: intent.patch.queued,
      previousReceiptRevision: intent.patch.previousReceiptRevision,
      accepted: intent.stage === 'accepted',
      error: intent.stage === 'refused' ? intent.error?.message : undefined,
      failureCode: intent.stage === 'refused' ? intent.error?.code : undefined,
    })),
  }))

  return {
    resource,
    restore,
    active: new Map<string, ReturnType<typeof sendChatMessage>>(),
  }
}

export function useMessageDelivery({
  titanId,
  storageIdentity,
  card,
  entries = EMPTY_ENTRIES,
  queued,
  connected,
  command,
  outside: routeOutside = false,
}: {
  titanId: string
  storageIdentity: string
  card: string
  entries?: ChatEntry[]
  queued: Set<string>
  connected: boolean
  command: Command
  outside?: boolean
}) {
  const key = messageDeliveryKey({
    titanId,
    card,
  })
  const delivery = useMemo(
    () => {
      const existing = deliveries.get(key)

      if (existing) {
        return existing
      }

      const created = createDelivery({
        key,
        card,
      })
      deliveries.set(
        key,
        created,
      )

      return created
    },
    [
      key,
      card,
    ],
  )
  const { resource } = delivery
  const modelNames = useModelNames()
  const snapshot = useSyncExternalStore(
    resource.subscribe,
    resource.snapshot,
  )

  useLayoutEffect(
    () => resource.confirm({ state: entries }),
    [
      resource,
      entries,
    ],
  )

  useLayoutEffect(
    () => {
      for (const entry of entries) {
        if (entry.receipt !== 'failed' || entry.received) {
          continue
        }

        const id = entry.replyId ?? entry.reference ?? entry.id
        const intent = snapshot.intents.find(intent => intent.id === id)

        const fresh = entry.receiptRevision !== undefined
          && entry.receiptRevision !== intent?.patch.previousReceiptRevision

        if (intent?.stage === 'accepted' && fresh) {
          resource.refuse({
            id,
            error: new CommandFailure({
              message: entry.waiting ?? 'The message could not be sent',
              code: 'REFUSED',
            }),
          })
        }
      }
    },
    [
      entries,
      snapshot.intents,
      resource,
    ],
  )

  useEffect(
    () => {
      const refresh = () => {
        for (const message of readUnsent({
          key: card === TITAN_CARD ? titanId : card,
          titanId: storageIdentity,
        })) {
          delivery.restore({
            message: {
              id: message.id,
              text: message.text,
              at: message.at,
              error: message.failed,
              toTitan: card !== TITAN_CARD,
            },
          })
        }
      }

      const settled = (event: Event) => {
        if (!(event instanceof CustomEvent) || event.detail.titanId !== titanId
          || (event.detail.card ?? TITAN_CARD) !== card) {
          return
        }

        if (delivery.active.has(event.detail.id)) {
          return
        }

        if (event.detail.refusal === undefined) {
          resource.accept({ id: event.detail.id })
        } else {
          resource.refuse({
            id: event.detail.id,
            error: new CommandFailure({
              message: event.detail.refusal,
              code: 'REFUSED',
            }),
          })
          refresh()
        }
      }

      refresh()
      window.addEventListener(
        TITAN_SEND_SETTLED,
        settled,
      )

      return () => window.removeEventListener(
        TITAN_SEND_SETTLED,
        settled,
      )
    },
    [
      card,
      titanId,
      storageIdentity,
      delivery,
      resource,
    ],
  )

  const send = async ({
    id,
    text,
    targetAgent,
    outside = routeOutside,
    toTitan = false,
    queue = false,
  }: {
    id: string
    text: string
    targetAgent?: AgentConfig
    outside?: boolean
    toTitan?: boolean
    queue?: boolean
  }) => {
    const active = delivery.active.get(id)

    if (active) {
      try {
        return await active
      } catch {
        return undefined
      }
    }

    const existing = resource.snapshot().intents.find(intent => intent.id === id)
    let message: OutgoingMessage = existing?.patch ?? {
      id,
      replyId: id,
      text,
      at: new Date().toISOString(),
      kind: 'message',
      role: 'user',
      receipt: 'queued',
      targetAgent,
      outside,
      toTitan,
      queued: queue,
    }

    const previous = entries.find(entry => represents({
      entry,
      id,
    }))

    if (previous?.receipt === 'failed' && existing?.stage !== 'unknown') {
      message = {
        ...message,
        previousReceiptRevision: previous.receiptRevision,
      }
    }

    if (!existing) {
      resource.enqueue({
        id,
        targets: [card],
        delivery: 'idempotent',
        patch: message,
      })
    } else if (existing.stage === 'unknown' || existing.stage === 'refused' || existing.stage === 'confirmed') {
      resource.retry({
        id,
        patch: message,
      })
    }

    const checking = () => resource.unknown({
      id,
      error: new CommandFailure({
        message: 'Checking…',
        code: 'CHECKING',
        outcome: 'unknown',
      }),
    })
    resource.sending({ id })
    const sending = sendChatMessage({
      command,
      card,
      text: message.text,
      id,
      agent: message.targetAgent,
      outside: message.outside ?? outside,
      toTitan: message.toTitan,
      queue: message.queued,
      onChecking: checking,
      ownedByMessage: true,
    })
    delivery.active.set(
      id,
      sending,
    )

    try {
      const result = await sending
      delivery.active.delete(id)
      const failure = receiptFailure({ receipt: result })

      if (failure) {
        resource.refuse({
          id,
          error: failure,
        })
      } else {
        resource.accept({ id })
      }

      return result
    } catch (error) {
      delivery.active.delete(id)
      const failure = error instanceof CommandFailure ? error : new CommandFailure({
        message: error instanceof Error ? error.message : String(error),
        code: 'FAILED',
      })

      if (failure.outcome === 'unknown') {
        resource.unknown({
          id,
          error: failure,
        })
      } else {
        resource.refuse({
          id,
          error: failure,
        })
      }
    } finally {
      delivery.active.delete(id)
    }
  }

  useEffect(
    () => {
      if (!connected) {
        return
      }

      for (const intent of resource.snapshot().intents) {
        if (intent.stage === 'unknown') {
          send({
            id: intent.id,
            text: intent.patch.text,
          })
        }
      }
    },
    [
      connected,
      resource,
    ],
  )

  const pending = snapshot.intents.filter(intent => intent.stage !== 'confirmed'
    && !entries.some(entry => represents({
      entry,
      id: intent.id,
    })))
    .filter(intent => !intent.patch.queued || intent.stage === 'refused'
      || !connected && !queued.has(intent.id))
    .map<ChatEntry>(intent => {
      const waitingForReceipt = awaitsRecordedReceipt({ intent })

      return {
        ...intent.patch,
        sending: waitingForReceipt || intent.stage !== 'accepted' && intent.stage !== 'refused',
        checking: intent.stage === 'unknown' || waitingForReceipt,
        unsent: intent.stage === 'refused' && !waitingForReceipt ? intent.error?.message : undefined,
        waiting: intent.patch.targetAgent ? queuedAgentLabel({
          agent: intent.patch.targetAgent,
          names: modelNames,
        }) : undefined,
      }
    })
  const shown = entries.filter(entry => !entry.removed && !waitsInQueue({
    entry,
    queued,
  }))
    .map<ChatEntry>(entry => {
      const id = entry.replyId ?? entry.reference ?? entry.id
      const intent = snapshot.intents.find(intent => intent.id === id)
      const previousFailure = awaitsRecordedReceipt({ intent }) && entry.receipt === 'failed'
        && entry.receiptRevision === intent?.patch.previousReceiptRevision
      const retrying = intent?.stage === 'pending' || intent?.stage === 'sending'
        || intent?.stage === 'unknown' || previousFailure
      let unsent = entry.unsent

      if (retrying) {
        unsent = undefined
      } else if (entry.receipt === 'failed' && entry.waiting !== 'stopped') {
        unsent = entry.waiting
      }

      return {
        ...entry,
        sending: retrying,
        checking: intent?.stage === 'unknown' || previousFailure,
        unsent,
      }
    })

  const remove = ({
    entry,
    drafts,
  }: {
    entry: ChatEntry
    drafts: ChatDrafts
  }) => removeMessage({
    drafts,
    text: entry.text,
    remove: async () => {
      const id = entry.replyId ?? entry.reference ?? entry.id
      const current = [
        ...shown,
        ...pending,
      ].find(item => represents({
        entry: item,
        id,
      }))

      const intent = resource.snapshot().intents.find(intent => intent.id === id)
      const unsettled = intent && [
        'pending',
        'sending',
        'unknown',
      ].includes(intent.stage)

      const removable = current && removableMessage({ entry: current })

      if (!removable || unsettled || delivery.active.has(id)) {
        return false
      }

      const recorded = entries.some(item => represents({
        entry: item,
        id,
      }))

      if (recorded) {
        const removing = command(queueCommand({
          card: entry.replyId ? card : TITAN_CARD,
          id,
          change: 'remove',
        }))
        delivery.active.set(
          id,
          removing,
        )

        try {
          await removing
        } finally {
          delivery.active.delete(id)
        }

        resource.accept({
          id,
          complete: true,
        })
      }

      const discarded = resource.discardRefused({ id })

      if (!discarded && !recorded) {
        return false
      }

      removeUnsent({
        key: card === TITAN_CARD ? titanId : card,
        titanId: storageIdentity,
        id,
      })

      return true
    },
  })

  return {
    key,
    entries: shown,
    pending,
    send,
    remove,
  }
}
