import { spawn, type ChildProcess } from 'node:child_process'
import { trackDictations } from './dictations.ts'
import { observeVoiceLine } from './observability.ts'
import { log } from '#core/diagnostics.ts'
import { TitanError } from '#store/errors.ts'
import { voiceProgram, type VoiceProgramOptions } from './program.ts'
import { isVoiceStatus, VOICE_MODEL, type VoiceStatus } from './model.ts'

const START_TIMEOUT_MS = 20_000
const REQUEST_TIMEOUT_MS = 120_000
const MAX_REPLY_BYTES = 1024 * 1024
const MAX_READY_BYTES = 4096

function missingStatus(): VoiceStatus {
  const model = {
    id: VOICE_MODEL,
    name: 'Cohere Transcribe 2 (Q8)',
    filename: 'cohere-transcribe-2.0-Q8_0.gguf',
    bytes: 2352361856,
    license: 'Apache-2.0',
    installed: false,
    checked: false,
  }

  return {
    phase: 'missing',
    model,
    models: [model],
    downloadedBytes: 0,
    totalBytes: model.bytes,
    capabilities: {
      warm: true,
      download: true,
      delete: false,
    },
  }
}

export function createVoiceService({ ...options }: VoiceProgramOptions = {}) {
  const program = voiceProgram(options)
  let child: ChildProcess | undefined
  let starting: Promise<string> | undefined
  let stopped = false

  const managedUrl = (): Promise<string> => {
    if (starting) {
      return starting
    }

    const binary = program.path()

    if (stopped) {
      throw new Error('Voice server is stopped')
    }

    if (!binary) {
      throw new Error('Voice server is not installed')
    }

    const startup = new Promise<string>((
      resolve,
      reject,
    ) => {
      const launched = spawn(
        binary,
        [
          '--port',
          '0',
          '--parent-stdin',
        ],
        {
          windowsHide: true,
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

          const newline = text.indexOf('\n')
          const readyBytes = newline < 0 ? text.length : newline

          if (readyBytes > MAX_READY_BYTES) {
            clearTimeout(timer)
            launched.kill()
            reject(new Error('invalid voice server startup response'))

            return
          }

          if (newline < 0) {
            return
          }

          const line = text.slice(
            0,
            newline,
          )
          launched.stdout.removeAllListeners('data')
          launched.stdout.resume()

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
            clearTimeout(timer)
            launched.kill()
            reject(new Error('invalid voice server startup response'))
          }
        },
      )
    }).catch(error => {
      if (starting === startup) {
        child = undefined
        starting = undefined
      }

      throw error
    })

    starting = startup

    return startup
  }

  const upstream = async ({
    serverUrl,
    path,
    method,
    body,
    signal,
    idleUnload,
  }: {
    serverUrl: string
    path: string
    method: string
    body?: FormData | string
    signal: AbortSignal
    idleUnload?: string
  }) => {
    if (stopped) {
      throw new Error('voice server is stopped')
    }

    const headers: Record<string, string> = {}

    if (typeof body === 'string') {
      headers['content-type'] = 'application/json'
    }

    if (idleUnload && !serverUrl) {
      headers['x-othrys-idle-unload'] = idleUnload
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
        headers,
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
  }

  // Older programs go only once the updated one has answered.
  const updateProgram = () => program.update({
    ready: async ({ signal }) => {
      try {
        const answer = await upstream({
          serverUrl: '',
          path: '/voice/status',
          method: 'GET',
          signal,
        })

        if (answer.status !== 200 || !isVoiceStatus({ value: answer.body })) {
          throw new Error('The updated voice server did not answer')
        }

        await program.removeOlder()
      } catch (error) {
        log({
          operation: 'voice.program.error',
          level: 'error',
          code: 'VOICE_UNAVAILABLE',
          error,
        })
      }
    },
  })

  return {
    dictations: trackDictations(),
    updateProgram,
    async request({ ...input }: Parameters<typeof upstream>[0]) {
      if (stopped) {
        throw new Error('Voice server is stopped')
      }

      if (input.serverUrl) {
        return upstream(input)
      }

      await updateProgram()

      if (input.path === '/voice/warm' || input.path === '/v1/audio/transcriptions') {
        await program.updated()
      }

      const server = await program.status()

      if (input.path === '/voice/download') {
        if (!server.installed && child) {
          child.kill()
          child = undefined
          starting = undefined
        }

        program.download({
          ready: async ({ signal }) => {
            const downloading = await upstream({
              ...input,
              signal,
            })

            if (downloading.status !== 200) {
              throw new Error('Model download could not start')
            }

            await program.removeOlder()
          },
        })
      }

      if (!server.installed) {
        const phase = server.phase === 'downloading' || server.phase === 'verifying' || server.phase === 'error' ? server.phase : 'missing'
        const status = {
          ...missingStatus(),
          phase,
          server,
          error: server.error,
          capabilities: {
            warm: false,
            download: server.available,
            delete: false,
          },
        }

        if (input.path === '/v1/audio/transcriptions') {
          return {
            status: server.available ? 409 : 503,
            body: {
              ...status,
              error: server.error ?? 'Download the voice model first.',
              code: server.available ? 'MODEL_MISSING' : 'VOICE_UNAVAILABLE',
            },
          }
        }

        if (input.path === '/voice/warm') {
          return {
            status: 200,
            body: {
              ...status,
              phase: 'missing',
              status,
            },
          }
        }

        return {
          status: 200,
          body: status,
        }
      }

      const result = await upstream(input.path === '/voice/download' ? {
        ...input,
        path: '/voice/status',
        method: 'GET',
        body: undefined,
      } : input)

      if (result.status === 200 && input.path !== '/v1/audio/transcriptions' && isVoiceStatus({ value: result.body })) {
        const status = result.body as VoiceStatus
        const decorated = {
          ...status,
          server,
          model: {
            ...status.model,
            checked: true,
          },
        }

        if (input.path === '/voice/warm') {
          return {
            ...result,
            body: {
              ...decorated,
              status: {
                ...(status as VoiceStatus & { status: VoiceStatus }).status,
                server,
              },
            },
          }
        }

        return {
          ...result,
          body: decorated,
        }
      }

      return result
    },
    async close() {
      stopped = true
      child?.stdin?.end()
      child?.kill()
      await program.close()
    },
  }
}
