import { client, methods, ndJsonStream, PROTOCOL_VERSION, RequestError, type SessionNotification } from '@agentclientprotocol/sdk'
import { spawn } from 'node:child_process'
import { Readable, Writable } from 'node:stream'
import type { Provider } from './provider.ts'
import { lowerAgentPriority } from './agent-priority.ts'
import { stopChild } from './stop-child.ts'

const REQUEST_TIMEOUT_MS = 30_000
const STDERR_TAIL = 4000

export const acpError = ({ error }: { error: unknown }): Error => {
  if (error instanceof RequestError && error.code === RequestError.authRequired().code) {
    return RequestError.authRequired(
      error.data,
      error.message,
    )
  }

  return error instanceof Error ? error : new Error(String(error))
}

export async function openAcp({
  cwd,
  env,
  command,
  update,
  spawned,
  stopGrace,
  signal,
}: {
  cwd: string
  env: NodeJS.ProcessEnv
  command: string[]
  update({ notification }: { notification: SessionNotification }): void
  spawned?: Parameters<Provider['open']>[0]['spawned']
  stopGrace?: number
  signal?: AbortSignal
}) {
  signal?.throwIfAborted()
  const [
    program,
    ...args
  ] = command

  if (!program) {
    throw new Error('An ACP agent needs its command')
  }

  const child = spawn(
    program,
    args,
    {
      cwd,
      env,
      stdio: 'pipe',
      detached: true,
      signal,
    },
  )
  let stderr = ''
  child.stderr.setEncoding('utf8')
  child.stderr.on(
    'data',
    (chunk: string) => {
      stderr = (stderr + chunk).slice(-STDERR_TAIL)
    },
  )
  const exited = new Promise<void>(resolve => {
    child.once(
      'close',
      () => resolve(),
    )
  })
  let stopping: Promise<void> | undefined
  const connection = client()
    .onRequest(
      methods.client.session.requestPermission,
      ({ params: { options } }) => {
        const allow = options.find(option => option.kind === 'allow_once')
        ?? options.find(option => option.kind === 'allow_always')

        return {
          outcome: allow
            ? {
              outcome: 'selected' as const,
              optionId: allow.optionId,
            }
            : { outcome: 'cancelled' as const },
        }
      },
    )
    .onNotification(
      methods.client.session.update,
      ({ params }) => update({ notification: params }),
    )
    .connect(ndJsonStream(
      Writable.toWeb(child.stdin),
      // KEEP: Node and the SDK declare the same web stream through different standard libraries.
      Readable.toWeb(child.stdout) as unknown as Parameters<typeof ndJsonStream>[1],
    ))
  const fail = (error: Error) => connection.close(error)
  child.once(
    'error',
    fail,
  )
  child.stdin.on(
    'error',
    fail,
  )

  const close = () => {
    stopping ??= (async () => {
      connection.close()
      stopChild({
        child,
        grace: stopGrace,
      })
      await exited
    })()

    return stopping
  }

  const ended = connection.closed.then(() => {
    if (stopping) {
      return new Promise<Error>(() => {})
    }

    stopChild({
      child,
      grace: stopGrace,
    })

    return new Error(`ACP agent connection ended${stderr.trim() ? `: ${stderr.trim()}` : ''}`)
  })

  lowerAgentPriority({ child })
  spawned?.({ child })

  try {
    const initialized = await connection.agent.request(
      methods.agent.initialize,
      {
        protocolVersion: PROTOCOL_VERSION,
        clientInfo: {
          name: 'Othrys',
          version: '1',
        },
        clientCapabilities: {},
      },
      acpRequestOptions(),
    )

    if (initialized.protocolVersion !== PROTOCOL_VERSION) {
      throw new Error(`ACP protocol ${initialized.protocolVersion} is unsupported; Othrys uses v1`)
    }

    return {
      connection,
      initialized,
      ended,
      exited,
      close,
    }
  } catch (error) {
    await close()
    throw acpError({ error })
  }
}

export const acpRequestOptions = () => ({
  cancellationSignal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  stopWaitingOnCancel: true,
})
