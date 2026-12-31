import type { IncomingMessage, ServerResponse } from 'node:http'
import { log } from '#diagnostics/diagnostics.ts'
import { readBody, reply } from '#connection/server-http.ts'
import type { ComputerService } from './computer.service.ts'
import { computerGreeting } from './guide.ts'
import { COMPUTER_PATH, holdsKey } from './running.ts'
import { computerOn } from './settings.ts'

const PROTOCOLS = [
  '2025-06-18',
  '2025-03-26',
  '2024-11-05',
]
const METHOD_NOT_FOUND = -32601
const INTERNAL_ERROR = -32603
const CANCELLED = 'notifications/cancelled'

interface Message {
  id?: string | number
  method?: string
  params?: Record<string, unknown>
}

class RelayError extends Error {
  code: number
  constructor({
    code,
    message,
  }: {
    code: number
    message: string
  }) {
    super(message)
    this.code = code
  }
}

const object = ({ value }: { value: unknown }) =>
  typeof value === 'object' && value !== null ? value as Record<string, unknown> : {}

async function answerTo({
  message: {
    method,
    params = {},
  },
  titanId,
  task,
  service,
  signal,
}: {
  message: Message
  titanId: string
  task: string
  service: ComputerService
  signal: AbortSignal
}): Promise<unknown> {
  switch (method) {
    case 'initialize': {
      const asked = PROTOCOLS.find(version => version === params.protocolVersion)

      return {
        protocolVersion: asked ?? PROTOCOLS[0],
        capabilities: { tools: {} },
        serverInfo: {
          name: 'othrys-computer',
          version: '1',
        },
        instructions: (await computerGreeting()).instructions,
      }
    }
    case 'ping':
      return {}
    case 'tools/list':
      return { tools: (await computerGreeting()).tools }
    case 'tools/call':
      return await service.call({
        titanId,
        task,
        name: String(params.name),
        args: object({ value: params.arguments }),
        signal,
      })
    default:
      throw new RelayError({
        code: METHOD_NOT_FOUND,
        message: `Unknown method ${method}`,
      })
  }
}

export async function computerRoute({
  req,
  res,
  path,
  service,
}: {
  req: IncomingMessage
  res: ServerResponse
  path: string
  service: ComputerService
}): Promise<void> {
  const [
    , titanId = '',
    task = '',
  ] = COMPUTER_PATH.exec(path)?.map(decodeURIComponent) ?? []

  if (!holdsKey({
    titanId,
    task,
    authorization: req.headers.authorization,
  })) {
    return reply({
      res,
      status: 401,
      body: { error: 'missing or wrong key' },
    })
  }

  if (!computerOn({ titanId })) {
    return reply({
      res,
      status: 403,
      body: { error: 'computer use is off for this Titan' },
    })
  }

  // KEEP: Othrys sends nothing on its own, so there is no stream to open and no session to end.
  if (req.method !== 'POST') {
    return reply({
      res,
      status: 405,
      body: { error: 'method not allowed' },
    })
  }

  const body = await readBody({ req })

  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    return reply({
      res,
      status: 400,
      body: { error: 'request must be one JSON-RPC message' },
    })
  }

  const message = body as Message
  const place = {
    titanId,
    task,
  }

  if (message.id === undefined) {
    if (message.method === CANCELLED) {
      service.hangUp(place)
    }

    return void res.writeHead(202).end()
  }

  // KEEP: An agent whose turn was stopped hangs up, and its hands stop with it.
  const hungUp = new AbortController()
  res.once(
    'close',
    () => {
      if (!res.writableEnded) {
        hungUp.abort()
        service.hangUp(place)
      }
    },
  )

  try {
    const result = await answerTo({
      message,
      ...place,
      service,
      signal: hungUp.signal,
    })
    reply({
      res,
      status: 200,
      body: {
        jsonrpc: '2.0',
        id: message.id,
        result,
      },
    })
  } catch (error) {
    if (!(error instanceof RelayError)) {
      log({
        operation: 'computer.relay',
        level: 'error',
        name: message.method,
        titanId,
        taskId: task,
        error,
      })
    }

    reply({
      res,
      status: 200,
      body: {
        jsonrpc: '2.0',
        id: message.id,
        error: {
          code: error instanceof RelayError ? error.code : INTERNAL_ERROR,
          message: error instanceof Error ? error.message : 'Unknown error',
        },
      },
    })
  }
}
