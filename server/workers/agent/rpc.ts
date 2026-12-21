import type { ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { object } from '#workers/transcript-usage.ts'

type ObjectValue = Record<string, unknown>
type RpcEvent = ObjectValue & { type: string }
const REQUEST_TIMEOUT_MS = 30_000
const CLOSE_GRACE_MS = 5000
const STDERR_TAIL = 4000

export function rpcConnection({ child }: { child: ChildProcess }) {
  const pending = new Map<string, {
    resolve({ value }: { value: ObjectValue }): void
    reject({ error }: { error: Error }): void
    timer: ReturnType<typeof setTimeout>
  }>()
  const listeners = new Set<({ event }: { event: RpcEvent }) => void>()
  let buffered = ''
  let stderr = ''
  let resolveEnded: ({ error }: { error: Error }) => void = () => {}
  const ended = new Promise<Error>(resolve => {
    resolveEnded = ({ error }) => resolve(error)
  })
  let closed = false
  let stopping = false

  const fail = ({ error }: { error: Error }) => {
    if (closed) {
      return
    }

    closed = true

    for (const waiting of pending.values()) {
      clearTimeout(waiting.timer)
      waiting.reject({ error })
    }

    pending.clear()
    resolveEnded({ error })
  }

  child.stdin?.on(
    'error',
    error => fail({ error }),
  )
  child.stdout?.setEncoding('utf8')
  child.stderr?.setEncoding('utf8')
  child.stderr?.on(
    'data',
    (chunk: string) => {
      stderr = (stderr + chunk).slice(-STDERR_TAIL)
    },
  )
  child.stdout?.on(
    'data',
    (chunk: string) => {
      buffered += chunk
      let newline = buffered.indexOf('\n')

      while (newline !== -1) {
        const line = buffered.slice(
          0,
          newline,
        ).replace(
          /\r$/,
          '',
        )
        buffered = buffered.slice(newline + 1)
        newline = buffered.indexOf('\n')

        if (!line.trim()) {
          continue
        }

        let record: ObjectValue

        try {
          record = object({ value: JSON.parse(line) })
        } catch {
          continue
        }

        if (record.type === 'response' && typeof record.id === 'string' && pending.has(record.id)) {
          const waiting = pending.get(record.id)!
          pending.delete(record.id)
          clearTimeout(waiting.timer)

          if (record.success === false) {
            waiting.reject({ error: new Error(typeof record.error === 'string' ? record.error : `Agent refused ${String(record.command)}`) })
          } else {
            waiting.resolve({ value: object({ value: record.data }) })
          }
        } else if (typeof record.type === 'string') {
          for (const listen of listeners) {
            listen({ event: record as RpcEvent })
          }
        }
      }
    },
  )
  child.on(
    'error',
    error => fail({ error }),
  )
  child.on(
    'exit',
    code => fail({
      error: new Error(`Agent exited${code === null ? '' : ` with code ${code}`}${stderr.trim() ? `: ${stderr.trim().split('\n')
        .at(-1)}` : ''}`),
    }),
  )

  return {
    ended,
    listen({ listener }: { listener: ({ event }: { event: RpcEvent }) => void }) {
      listeners.add(listener)

      return () => listeners.delete(listener)
    },
    request({
      command,
      timeout = REQUEST_TIMEOUT_MS,
    }: {
      command: ObjectValue & { type: string }
      timeout?: number
    }): Promise<ObjectValue> {
      if (closed) {
        return Promise.reject(new Error('The agent session is closed'))
      }

      const id = randomUUID()

      return new Promise((
        resolve,
        reject,
      ) => {
        const timer = setTimeout(
          () => {
            pending.delete(id)
            reject(new Error(`Agent did not answer ${command.type} in time`))
          },
          timeout,
        )
        pending.set(
          id,
          {
            resolve: ({ value }) => resolve(value),
            reject: ({ error }) => reject(error),
            timer,
          },
        )
        child.stdin?.write(`${JSON.stringify({
          ...command,
          id,
        })}\n`)
      })
    },
    close() {
      if (stopping) {
        return
      }

      stopping = true
      child.stdin?.end()
      const timer = setTimeout(
        () => child.kill('SIGKILL'),
        CLOSE_GRACE_MS,
      )
      timer.unref()
      child.once(
        'exit',
        () => clearTimeout(timer),
      )
      child.kill('SIGTERM')
      fail({ error: new Error('The agent session closed') })
    },
  }
}
