import { settleSavedCommand } from '#web-titan/outbox.ts'
import type { ServerMessage } from '#core/server-transport.ts'
import type { TitanSummary } from '#core/server-titans.ts'
import { DISPATCH_CHANGED } from '#web-workers/heads-dispatch.ts'
import { reminderTime } from '#tasks/time.ts'
import { saveEventId, savedReply } from '#core/save-receipts.ts'
import { commandTimeout, retryable } from './connection-protocol.ts'
import { argument, currentRevision, optimisticState } from '#web-tasks/optimistic.ts'
import { commandArguments, editTargets } from './pending-state.ts'
import { CommandFailure } from '#web-shared/pending-intents.ts'
import type { Scope, Request, TitanListResource } from './connection-model.ts'
import type { Receipt } from './connection.ts'
import { turnTarget } from '#web-workers/pending-turns.ts'
import type { SendTimings } from './send-timings.ts'

const backgroundRequest = ({ request }: { request: { name: string } }) => request.name === 'draft' || request.name === 'thread'

export function createConnectionRequests({
  connection,
  scopes,
  requests,
  titans,
  publish,
  subscribe,
  persistSaves,
  send,
  updateTitans,
  sendTimings,
}: {
  connection: {
    readonly socket: WebSocket | null
    readonly starting?: boolean
  }
  scopes: Map<string, Scope>
  requests: Map<string, Request>
  titans: TitanListResource
  publish(): void
  subscribe({ scope }: { scope: Scope }): void
  persistSaves({ scope }: { scope: Scope }): void
  updateTitans({ rows }: { rows: TitanSummary[] }): void
  send({ message }: { message: unknown }): void
  sendTimings: SendTimings
}) {
  const queueResend = ({
    request,
    error,
  }: {
    request: Request
    error: CommandFailure
  }) => {
    if (request.saveId || request.optimistic) {
      request.checking = true
      request.unconfirmed()
    }

    if (request.sent) {
      if (request.optimistic) {
        request.scope.resource.unknown({
          id: request.id,
          error,
        })
      }

      if (request.creation) {
        titans.unknown({
          id: request.creation,
          error,
        })
      }
    }

    request.sent = false
  }

  const flush = () => {
    if (connection.starting || connection.socket?.readyState !== WebSocket.OPEN) {
      return
    }

    const editing = new Set<Scope>()

    for (const scope of scopes.values()) {
      if (scope.resource.snapshot().intents.some(intent => intent.stage === 'accepted')) {
        editing.add(scope)
      }
    }

    for (const request of requests.values()) {
      if (request.sent && request.optimistic) {
        editing.add(request.scope)
      }
    }

    for (const request of requests.values()) {
      const waitingForTarget = request.scope.resource.snapshot().intents.some(intent =>
        request.dependencies.includes(intent.id) && intent.stage !== 'confirmed')
      const blocked = waitingForTarget || (request.optimistic && editing.has(request.scope))

      if (request.sent || !request.scope.ready || blocked) {
        continue
      }

      const intent = request.scope.resource.snapshot().intents
        .find(intent => intent.id === request.id)

      if (intent?.stage === 'refused') {
        continue
      }

      if (request.optimistic) {
        editing.add(request.scope)
        request.args = currentRevision({
          state: request.scope.resource.snapshot().confirmed,
          edit: request,
        })
        request.scope.resource.sending({ id: request.id })
      }

      request.sent = true
      request.timer = setTimeout(
        () => {
          const error = new CommandFailure({
            message: 'Send could not be confirmed. Check its outcome before retrying.',
            code: 'TIMEOUT',
            outcome: 'unknown',
          })

          if (request.retry) {
            queueResend({
              request,
              error,
            })
            publish()
            flush()

            return
          }

          requests.delete(request.id)
          request.reject({ error })

          if (!backgroundRequest({ request })) {
            request.scope.error = error.message
          }

          publish()
        },
        commandTimeout(request),
      )
      send({
        message: {
          type: 'command',
          scope: request.scope.id,
          id: request.id,
          name: request.name,
          args: request.args,
        },
      })
    }
  }

  function command({
    scope,
    name,
    args,
    creation,
    onChecking,
    savedId,
  }: {
    scope: Scope
    name: string
    args: string[]
    creation?: string
    onChecking?(): void
    savedId?: string
  }): Promise<Receipt> {
    const startupRead = name === 'models' || (name === 'rule' && [
      'list',
      'show',
    ].includes(args[0] ?? ''))

    if (connection.starting && savedId === undefined && name !== 'page' && name !== 'thread' && !startupRead) {
      return Promise.reject(new CommandFailure({
        message: 'Othrys is starting. Saved data is read-only.',
        code: 'STARTING',
      }))
    }

    const id = savedId ?? crypto.randomUUID()
    const saveId = saveEventId({
      command: {
        type: 'command',
        id,
        name,
        args,
      },
    })
    const pending = saveId ? [...requests.values()].find(request => request.scope === scope
      && request.saveId === saveId && request.name === name
      && JSON.stringify(request.args) === JSON.stringify(args)) : undefined

    if (pending?.completion) {
      if (onChecking) {
        const unconfirmed = pending.unconfirmed

        pending.unconfirmed = () => {
          unconfirmed()
          onChecking()
        }
      }

      if (pending.checking) {
        onChecking?.()
      }

      return pending.completion
    }

    const completion = new Promise<Receipt>((
      resolve,
      reject,
    ) => {
      if (!document.querySelector<HTMLMetaElement>('meta[name=othrys-token]')?.content) {
        reject(new CommandFailure({
          message: 'Open this Titan through othrys serve to send. Draft kept.',
          code: 'UNAUTHORIZED',
        }))

        return
      }

      if (name === 'task' && args[0] === 'remind' && args[2] !== 'clear') {
        args = [...args]
        args[2] = reminderTime({
          when: args[2] ?? '',
          now: new Date().toISOString(),
        })
      }

      if (name === 'task' && args[0] === 'defer-question') {
        const until = argument({
          args,
          flag: '--until',
        })

        if (until !== undefined && until !== 'clear') {
          const normalized = reminderTime({
            when: until,
            now: new Date().toISOString(),
          })
          const original = args
          args = original.map((
            value,
            index,
          ) => {
            if (original[index - 1] === '--until') {
              return normalized
            }

            if (value.startsWith('--until=')) {
              return `--until=${normalized}`
            }

            return value
          })
        }
      }

      // The page keeps no event ids, so a Titan message or agent change confirms only from its receipt.
      const confirmed = savedReply({
        command: {
          type: 'command',
          id,
          name,
          args,
        },
        state: scope.resource.snapshot().confirmed,
      })

      if (confirmed) {
        resolve(confirmed)

        return
      }

      let optimistic: boolean

      try {
        const view = scope.resource.snapshot().view
        optimistic = optimisticState({
          state: view,
          edit: {
            name,
            args,
          },
        }) !== view
        args = commandArguments({
          id,
          edit: {
            name,
            args,
          },
          persisted: optimistic,
          scope: scope.id,
        })
      } catch (error) {
        reject(error)

        return
      }

      const retry = optimistic || !!creation || (connection.starting && startupRead) || retryable({
        name,
        args,
      })

      if ((!scope.ready || connection.socket?.readyState !== WebSocket.OPEN) && !retry) {
        reject(new CommandFailure({
          message: 'This Titan is still connecting. Try again when it is ready.',
          code: 'NOT_RUNNING',
        }))

        return
      }

      const dependencies = scope.resource.snapshot().intents.filter(intent => {
        const isPending = ![
          'refused',
          'confirmed',
        ].includes(intent.stage)
        const isCreation = [
          'column',
          'task',
        ].includes(intent.patch.name)
          && intent.patch.args[0] === 'create'
        const targetsArgument = args.some(arg => intent.targets.includes(arg))

        return isPending && isCreation && targetsArgument
      }).map(intent => intent.id)

      if (optimistic) {
        const edit = {
          name,
          args,
        }
        const targets = editTargets({ edit })

        scope.resource.enqueue({
          id,
          targets,
          patch: edit,
          dependencies,
          delivery: 'idempotent',
        })
      }

      const state = scope.resource.snapshot().confirmed
      const target = turnTarget({
        name,
        args,
        state,
      })

      if (target) {
        const card = state.cards[target]
        const message = name === 'reply' ? args[2] : argument({
          args,
          flag: '--event-id',
        })
        const activity = card?.sessionActivity ?? card?.activity
        const wasWorking = activity === 'working'

        const isNewSend = savedId === undefined

        if (message && isNewSend) {
          const idleBadge = card?.agent && activity === 'finished' ? 'waiting' : 'starting'
          sendTimings.start({
            id,
            titanId: scope.id,
            card: target,
            messageId: message,
            badge: wasWorking ? undefined : idleBadge,
          })
        }

        const existing = scope.turns.snapshot().intents.find(intent => intent.id === id)

        if (existing?.stage === 'refused' || existing?.stage === 'unknown') {
          scope.turns.retry({ id })
        } else if (!existing) {
          scope.turns.enqueue({
            id,
            targets: [target],
            delivery: 'idempotent',
            patch: {
              card: target,
              message,
              afterSeq: state.seq,
              wasWorking,
              turnStartedAt: card?.turnStartedAt,
              stoppedAt: card?.stoppedAt,
            },
          })
        }
      }

      requests.set(
        id,
        {
          id,
          scope,
          name,
          args,
          optimistic,
          dependencies,
          retry,
          sent: false,
          creation,
          saveId,
          unconfirmed: () => onChecking?.(),
          resolve: ({ receipt }) => resolve(receipt),
          reject: ({ error }) => reject(error),
        },
      )

      if (optimistic || creation || saveId) {
        scope.error = ''
      }

      persistSaves({ scope })
      publish(); subscribe({ scope }); flush()
    })
    const request = requests.get(id)

    if (request) {
      request.completion = completion
    }

    return completion
  }

  const respond = ({
    scope,
    id,
    message,
  }: {
    scope: Scope
    id: string
    message: Extract<ServerMessage, { type: 'receipt' | 'error' }>
  }) => {
    const request = requests.get(id)

    if (!request || request.scope !== scope) {
      publish(); flush()

      return
    }

    if (request.creation && message.type === 'receipt' && Array.isArray(message.titans)) {
      updateTitans({ rows: message.titans as TitanSummary[] })
    }

    if (message.type === 'error' && request.saveId && message.saved !== false) {
      request.checking = true
      request.unconfirmed()
      publish()

      return
    }

    clearTimeout(request.timer)
    requests.delete(id)
    settleSavedCommand({
      command: {
        type: 'command',
        id,
        name: request.name,
        args: request.args,
      },
      titanId: scope.id,
      storageIdentity: scope.identity,
      refusal: message.type === 'error' ? message.error : undefined,
    })
    persistSaves({ scope })

    if (message.type === 'error') {
      const error = new CommandFailure({
        message: message.error,
        code: message.code,
        help: message.help,
      })

      if (request.optimistic) {
        scope.resource.refuse({
          id: request.id,
          error,
        })
      }

      scope.turns.refuse({
        id: request.id,
        error,
      })
      sendTimings.refused({ id: request.id })

      if (request.creation) {
        titans.refuse({
          id: request.creation,
          error,
        })
      }

      const cancelledSearch = request.name === 'oracle' && message.code === 'CANCELLED'

      if (!cancelledSearch && !backgroundRequest({ request })) {
        scope.error = message.error
      }

      request.reject({ error })
    } else {
      const reply = message.reply && typeof message.reply === 'object' ? message.reply : undefined
      const replyFailed = reply && 'state' in reply && reply.state === 'failed'

      sendTimings.received({ id: request.id })

      if (message.state === 'failed' || replyFailed) {
        sendTimings.turnFailed({ id: request.id })
        const replyDetail = replyFailed && 'detail' in reply ? reply.detail : undefined
        const reason = typeof replyDetail === 'string' ? replyDetail : message.detail
        const detail = typeof reason === 'string' ? reason : 'Turn could not start'
        scope.turns.refuse({
          id: request.id,
          error: new CommandFailure({
            message: detail,
            code: 'START_FAILED',
          }),
        })
      } else {
        scope.turns.accept({ id: request.id })
      }

      if (request.optimistic) {
        scope.resource.acknowledge({
          id: request.id,
          receipt: message,
        })
      }

      if ([
        'rule',
        'account',
      ].includes(request.name) && request.args[0] !== 'list') {
        window.dispatchEvent(new Event(DISPATCH_CHANGED))
      }

      request.resolve({ receipt: message })
    }

    publish(); flush()
  }

  const disconnectRequests = () => {
    for (const request of requests.values()) {
      clearTimeout(request.timer)

      if (request.retry) {
        queueResend({
          request,
          error: new CommandFailure({
            message: 'Connection lost before confirmation.',
            code: 'DISCONNECTED',
            outcome: 'unknown',
          }),
        })
      } else {
        requests.delete(request.id)
        request.reject({
          error: new CommandFailure({
            message: 'Send interrupted. Draft kept; check the outcome before retrying.',
            code: 'DISCONNECTED',
            outcome: 'unknown',
          }),
        })
      }
    }
  }

  return {
    command,
    flush,
    respond,
    disconnectRequests,
  }
}
