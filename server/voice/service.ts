import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { observeVoiceLine } from './observability.ts'
import { TitanError } from '#store/errors.ts'

const START_TIMEOUT_MS = 20_000
const REQUEST_TIMEOUT_MS = 120_000
const MAX_REPLY_BYTES = 1024 * 1024
const MAX_READY_BYTES = 4096

function binaryPath() {
  if (process.env.OTHRYS_VOICE_SERVER) {
    return process.env.OTHRYS_VOICE_SERVER
  }

  const name = process.platform === 'win32' ? 'othrys-voice-server.exe' : 'othrys-voice-server'
  const bundled = fileURLToPath(new URL(
    `../voice-server/${name}`,
    import.meta.url,
  ))
  const development = fileURLToPath(new URL(
    `../../voice-server/target/release/${name}`,
    import.meta.url,
  ))

  return existsSync(bundled) ? bundled : development
}

export function createVoiceService() {
  let child: ChildProcess | undefined
  let starting: Promise<string> | undefined
  let stopped = false

  const managedUrl = (): Promise<string> => {
    if (starting) {
      return starting
    }

    starting = new Promise<string>((
      resolve,
      reject,
    ) => {
      const launched = spawn(
        binaryPath(),
        [
          '--port',
          '0',
          '--parent-stdin',
        ],
        {
          stdio: [
            'pipe',
            'pipe',
            'pipe',
          ],
        },
      )
      let events = ''
      launched.stderr.on(
        'data',
        (bytes: Buffer) => {
          events += bytes.toString()
          let newline = events.indexOf('\n')

          while (newline >= 0) {
            observeVoiceLine({
              pid: launched.pid,
              line: events.slice(
                0,
                newline,
              ),
            })
            events = events.slice(newline + 1)
            newline = events.indexOf('\n')
          }

          if (events.length > MAX_READY_BYTES) {
            events = ''
          }
        },
      )
      child = launched
      let text = ''
      const timer = setTimeout(
        () => {
          launched.kill()
          reject(new Error('voice server startup timed out'))
        },
        START_TIMEOUT_MS,
      )
      launched.once(
        'error',
        () => {
          clearTimeout(timer)
          reject(new Error('voice server is not installed; build or install the voice server'))
        },
      )
      launched.once(
        'exit',
        () => {
          clearTimeout(timer)

          if (child === launched) {
            child = undefined
            starting = undefined
          }

          reject(new Error('voice server stopped'))
        },
      )
      launched.stdout.on(
        'data',
        (bytes: Buffer) => {
          text += bytes.toString()

          if (text.length > MAX_READY_BYTES) {
            launched.kill()
            reject(new Error('invalid voice server startup response'))

            return
          }

          const line = text.split('\n')[0]

          if (!text.includes('\n')) {
            return
          }

          try {
            const ready = JSON.parse(line) as { url: string }
            const url = new URL(ready.url)

            if (url.hostname !== '127.0.0.1' || url.protocol !== 'http:') {
              throw new Error('invalid listener')
            }

            clearTimeout(timer)
            resolve(url.href.replace(
              /\/$/,
              '',
            ))
          } catch {
            launched.kill()
            reject(new Error('invalid voice server startup response'))
          }
        },
      )
    }).catch(error => {
      starting = undefined
      throw error
    })

    return starting
  }

  return {
    async request({
      serverUrl,
      path,
      method,
      body,
      signal,
    }: {
      serverUrl: string
      path: string
      method: string
      body?: FormData | string
      signal: AbortSignal
    }) {
      if (stopped) {
        throw new Error('voice server is stopped')
      }

      const base = serverUrl || await managedUrl()
      const response = await fetch(
        `${base.replace(
          /\/$/,
          '',
        )}${path}`,
        {
          method,
          body,
          headers: typeof body === 'string' ? { 'content-type': 'application/json' } : undefined,
          signal: AbortSignal.any([
            signal,
            AbortSignal.timeout(REQUEST_TIMEOUT_MS),
          ]),
        },
      )
      const chunks: Uint8Array[] = []
      let size = 0

      if (response.body) {
        for await (const chunk of response.body) {
          size += chunk.byteLength

          if (size > MAX_REPLY_BYTES) {
            throw new TitanError({
              code: 'VALIDATION_ERROR',
              message: 'voice server response is too large',
            })
          }

          chunks.push(chunk)
        }
      }

      let result: unknown

      try {
        result = JSON.parse(Buffer.concat(chunks).toString())
      } catch {
        result = {
          error: 'voice server returned an invalid response',
          code: 'VOICE_UNAVAILABLE',
        }
      }

      return {
        status: response.status,
        body: result,
      }
    },
    close() {
      stopped = true
      child?.stdin?.end()
      child?.kill()
    },
  }
}
