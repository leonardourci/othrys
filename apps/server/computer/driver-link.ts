import type { ChildProcessByStdio } from 'node:child_process'
import type { Readable, Writable } from 'node:stream'
import { createInterface } from 'node:readline'
import { openDriverLink } from './driver.ts'
import { oneAtATime } from './turns.ts'

const PROTOCOL = '2025-06-18'
const CALL_MS = 5 * 60_000

export interface ToolContent {
  type: string
  text?: string
  data?: string
  mimeType?: string
}

export interface ToolResult {
  content: ToolContent[]
  isError?: boolean
  structuredContent?: Record<string, unknown>
  _meta?: Record<string, unknown>
}

interface Answer {
  id?: string | number
  method?: string
  params?: Record<string, unknown>
  result?: unknown
  error?: {
    code: number
    message: string
  }
}

const answerIn = ({ line }: { line: string }): Answer | undefined => {
  try {
    return JSON.parse(line) as Answer
  } catch {
    return undefined
  }
}

export class LinkClosed extends Error {
  constructor() {
    super('the connection to the driver is closed')
  }
}

export type DriverLink = Awaited<ReturnType<typeof connectDriver>>

// One agent's connection. Ending its process is what stops the agent at once, also in the middle of a text.
export async function connectDriver({
  alone = false,
  ended = () => {},
}: {
  alone?: boolean
  ended?(): void
}) {
  const child: ChildProcessByStdio<Writable, Readable, null> = openDriverLink({ alone })
  const waiting = new Map<number, PromiseWithResolvers<unknown>>()
  const steps = new Map<number, ({ done }: { done: number }) => void>()
  const inTurn = oneAtATime()
  let next = 0
  let closed = false

  const close = () => {
    if (closed) {
      return
    }

    closed = true
    child.kill('SIGKILL')

    for (const answer of waiting.values()) {
      answer.reject(new LinkClosed())
    }

    waiting.clear()
    ended()
  }

  child.once(
    'error',
    close,
  )
  child.once(
    'exit',
    close,
  )
  child.stdin.on(
    'error',
    close,
  )
  createInterface({ input: child.stdout }).on(
    'line',
    line => {
      const message = answerIn({ line })

      // An answer cut off by the end of its process, or a driver that speaks something else.
      if (!message) {
        close()

        return
      }

      if (message.method === 'notifications/progress') {
        const {
          progressToken,
          progress,
        } = message.params ?? {}
        steps.get(Number(progressToken))?.({ done: Number(progress) })

        return
      }

      const id = Number(message.id)
      const answer = waiting.get(id)
      waiting.delete(id)

      if (message.error) {
        answer?.reject(new Error(message.error.message))
      } else {
        answer?.resolve(message.result)
      }
    },
  )

  const send = ({ message }: { message: Record<string, unknown> }) => {
    if (closed) {
      throw new LinkClosed()
    }

    child.stdin.write(`${JSON.stringify({
      jsonrpc: '2.0',
      ...message,
    })}\n`)
  }

  const ask = async <Result>({
    method,
    params,
    id = ++next,
  }: {
    method: string
    params?: Record<string, unknown>
    id?: number
  }): Promise<Result> => {
    const answer = Promise.withResolvers<unknown>()
    waiting.set(
      id,
      answer,
    )
    send({
      message: {
        id,
        method,
        params,
      },
    })

    const limit = setTimeout(
      close,
      CALL_MS,
    ).unref()

    try {
      return await answer.promise as Result
    } finally {
      clearTimeout(limit)
    }
  }

  const greeting = await ask<{ instructions?: string }>({
    method: 'initialize',
    params: {
      protocolVersion: PROTOCOL,
      capabilities: {},
      clientInfo: {
        name: 'othrys',
        version: '1',
      },
    },
  }).catch(error => {
    close()

    throw error
  })
  send({ message: { method: 'notifications/initialized' } })

  return {
    instructions: greeting.instructions ?? '',
    ask,
    close,
    async tool({
      name,
      args,
      stepped,
    }: {
      name: string
      args: Record<string, unknown>
      stepped?({ done }: { done: number }): void
    }): Promise<ToolResult> {
      const id = ++next

      if (stepped) {
        steps.set(
          id,
          stepped,
        )
      }

      try {
        // The driver refuses a second call while one runs.
        return await inTurn({
          key: 'tools',
          run: () => ask<ToolResult>({
            id,
            method: 'tools/call',
            params: {
              name,
              arguments: args,
              _meta: { progressToken: id },
            },
          }),
        })
      } finally {
        steps.delete(id)
      }
    },
  }
}
