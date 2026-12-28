import { TitanError } from '#store/errors.ts'
import { createReadStream, existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { MAX_BODY } from '#connection/server-protocol.ts'
import { localRequest } from '#connection/local-request.ts'
import { setTimeout as delay } from 'node:timers/promises'
import { othrysHome } from '#store/paths.ts'
import { cliArguments } from './arguments.ts'
import { IDENTITY } from './request-context.ts'
import type { RunAnswer } from './api-run.ts'
import { join } from 'node:path'

// How long a command waits for a server that is starting; restart waits on its own.
const STARTING_MS = 10_000
const RETRY_MS = 100

const record = () => {
  try {
    return JSON.parse(readFileSync(
      join(
        othrysHome(),
        'server.json',
      ),
      'utf8',
    )) as {
      pid: number
      port: number
      httpSocket?: string
    }
  } catch {
    return undefined
  }
}

const alive = ({ pid }: { pid: number }) => {
  try {
    process.kill(
      pid,
      0,
    )

    return true
  } catch {
    return false
  }
}

export const serverRuns = (): boolean => {
  const server = record()

  return server !== undefined && alive(server)
}

// The command's stdin, only when it reads `--file -`; anything else leaves stdin alone.
const stdinText = ({ argv }: { argv: string[] }) => argv.some((
  arg,
  i,
) => arg === '--file=-' || (arg === '-' && argv[i - 1] === '--file'))
  ? readMessageInput({ source: process.stdin })
  : undefined

async function commandInput({ argv }: { argv: string[] }): Promise<{
  argv: string[]
  stdin?: string
}> {
  const parsed = cliArguments({ argv })
  const files = parsed.tokens.filter(token => token.kind === 'option' && token.name === 'file')
  const file = files[0]

  if (parsed.argv[0] !== 'send' || files.length !== 1 || file?.kind !== 'option' || !file.value) {
    return { argv }
  }

  if (file.value === '-') {
    return {
      argv,
      stdin: await stdinText({
        argv: [
          '--file',
          '-',
        ],
      }),
    }
  }

  const stdin = await readMessageInput({ source: createReadStream(file.value) })
  const forwarded = [...argv]

  if (file.inlineValue) {
    forwarded[file.index] = '--file=-'
  } else {
    forwarded[file.index + 1] = '-'
  }

  return {
    argv: forwarded,
    stdin,
  }
}

async function readMessageInput({ source }: {
  source: AsyncIterable<Buffer>
}): Promise<string> {
  const chunks: Buffer[] = []
  let bytes = 0

  for await (const chunk of source) {
    bytes += chunk.length

    if (bytes > MAX_BODY) {
      throw new Error('message input exceeds the request size limit')
    }

    chunks.push(chunk)
  }

  return Buffer.concat(chunks).toString('utf8')
}

function currentFolderOrHome(): string {
  try {
    return process.cwd()
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw error
    }

    return homedir()
  }
}

// Runs one command line in the server and answers with what it printed and its exit code.
async function send({
  port,
  httpSocket,
  argv,
  stdin,
}: {
  port: number
  httpSocket?: string
  argv: string[]
  stdin?: string
}): Promise<RunAnswer> {
  const body = JSON.stringify({
    argv,
    cwd: currentFolderOrHome(),
    env: Object.fromEntries(IDENTITY.flatMap(name => process.env[name] === undefined ? [] : [
      [
        name,
        process.env[name],
      ],
    ])),
    stdin,
  })

  const response = await localRequest({
    port,
    socket: httpSocket,
    path: '/api/run',
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'content-length': Buffer.byteLength(body),
      authorization: `Bearer ${readFileSync(
        join(
          othrysHome(),
          'token',
        ),
        'utf8',
      ).trim()}`,
    },
    body,
  })

  if (response.status !== 200) {
    throw new Error(`the Othrys server answered ${response.status}`)
  }

  return JSON.parse(response.text) as RunAnswer
}

const failure = ({
  argv,
  message,
  code,
  help,
}: {
  argv: string[]
  message: string
  code: string
  help?: string[]
}) => {
  const { json } = cliArguments({ argv })
  const output: {
    error: string
    code: string
    help?: string[]
  } = {
    error: message,
    code,
  }

  if (help?.length) {
    output.help = help
  }

  process.stderr.write(json ? `${JSON.stringify(output)}\n` : `${[
    `${code}: ${message}`,
    ...help ?? [],
  ].join('\n')}\n`)
  process.exitCode = code === 'VALIDATION_ERROR' ? 2 : 1
}

// Sends one command line to the running server and prints its answer; when it is down, its login service starts it.
export async function forward({ argv }: { argv: string[] }): Promise<void> {
  let input: Awaited<ReturnType<typeof commandInput>>

  try {
    input = await commandInput({ argv })
    // A default home that cannot be selected fails here, before the command reaches a server.
    othrysHome()
  } catch (error) {
    failure({
      argv,
      message: (error as Error).message,
      code: error instanceof TitanError ? error.code : 'VALIDATION_ERROR',
      help: error instanceof TitanError ? error.help : undefined,
    })

    return
  }

  argv = input.argv
  const stdin = input.stdin
  const end = Date.now() + STARTING_MS
  let started = false
  let last = 'it is not running'

  while (Date.now() <= end) {
    const server = record()

    if (server && alive(server)) {
      try {
        const answer = await send({
          port: server.port,
          httpSocket: server.httpSocket,
          argv,
          stdin,
        })
        const stdoutHoldsError = answer.stdoutHoldsError ?? answer.exitCode !== 0
        const stream = stdoutHoldsError ? process.stderr : process.stdout
        stream.write(answer.stdout)
        process.exitCode = answer.exitCode

        return
      } catch (error) {
        // Only a connection that never opened is safe to retry: a later failure may follow execution.
        const code = (error as NodeJS.ErrnoException).code
        const neverConnected = code === 'ECONNREFUSED'
          || (server.httpSocket !== undefined && code === 'ENOENT')

        if (!neverConnected) {
          failure({
            argv,
            message: (error as Error).message,
            code: 'SERVER_UNAVAILABLE',
          })

          return
        }

        last = (error as Error).message
      }
    } else if (!started) {
      started = true
      const { restartOthrys } = await import('#upgrade/restart.ts')
      const { serviceFile } = await import('#setup/service.ts')

      // Only the login service starts it; a server nobody installed is started by its owner.
      if (!existsSync(serviceFile().path)) {
        failure({
          argv,
          message: 'Othrys is not running',
          code: 'NOT_RUNNING',
        })

        return
      }

      try {
        await restartOthrys()
      } catch (error) {
        failure({
          argv,
          message: (error as Error).message,
          code: 'SERVER_UNAVAILABLE',
        })

        return
      }
    }

    await delay(RETRY_MS)
  }

  failure({
    argv,
    message: last,
    code: 'SERVER_UNAVAILABLE',
  })
}
