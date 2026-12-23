import { setTimeout as delay } from 'node:timers/promises'
import { log } from '#core/diagnostics.ts'
import { TitanError } from '#store/errors.ts'
import { trackDictations } from './dictations.ts'
import { isVoiceStatus, VOICE_MODEL, type VoiceStatus } from './model.ts'
import { findVoiceProcess, followVoiceProcess, programChecksum, startVoiceProcess, stopVoiceProcess } from './process.ts'
import { voiceProgram, type VoiceProgramOptions } from './program.ts'
import { VOICE_API_VERSION } from './protocol.ts'

const REQUEST_TIMEOUT_MS = 120_000
const MAX_REPLY_BYTES = 1024 * 1024
// An update takes over from the running program by then, whatever people dictate.
const SWITCH_WAIT_MS = 15 * 60_000
const SWITCH_POLL_MS = 500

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

async function isDownloadingModel({ url }: { url: string }): Promise<boolean> {
  try {
    const response = await fetch(
      `${url}/voice/status`,
      { signal: AbortSignal.timeout(5000) },
    )

    return (await response.json() as VoiceStatus).phase === 'downloading'
  } catch {
    return false
  }
}

export function createVoiceService({ ...options }: VoiceProgramOptions = {}) {
  const program = voiceProgram(options)
  const dictations = trackDictations()
  const closing = new AbortController()
  let connection: Promise<string> | undefined
  // The connection's address once the voice server answered it.
  let serving: string | undefined
  let reconnection: Promise<void> | undefined

  const connect = async () => {
    const binary = await program.path()
    const wanted = binary ? await programChecksum({ path: binary }) : undefined
    const running = await findVoiceProcess()
    const fits = wanted === undefined
      ? running?.apiVersion === VOICE_API_VERSION
      : running?.program === wanted

    if (running && fits) {
      try {
        return {
          url: running.url,
          ...await followVoiceProcess({
            url: running.url,
            signal: closing.signal,
          }),
        }
      } catch (error) {
        log({
          operation: 'voice.process.reconnect',
          level: 'warn',
          error,
        })
      }
    }

    if (!binary || !wanted) {
      throw new Error('Voice server is not installed')
    }

    const downloading = running !== undefined && await isDownloadingModel(running)
    await stopVoiceProcess()
    const { url } = await startVoiceProcess({
      binary,
      program: wanted,
      signal: closing.signal,
    })
    const followed = await followVoiceProcess({
      url,
      signal: closing.signal,
    })

    if (downloading) {
      await fetch(
        `${url}/voice/download`,
        {
          method: 'POST',
          signal: closing.signal,
        },
      )
    }

    return {
      url,
      ...followed,
    }
  }

  const managedUrl = (): Promise<string> => {
    if (closing.signal.aborted) {
      throw new Error('Voice server is stopped')
    }

    if (connection) {
      return connection
    }

    const connecting = connect()
    const current = connecting.then(({ url }) => url)
    connection = current

    const keep = async () => {
      try {
        const {
          url,
          ended,
        } = await connecting

        if (connection === current) {
          serving = url
        }

        await ended

        if (connection === current && !closing.signal.aborted) {
          log({
            operation: 'voice.process.end',
            level: 'warn',
          })
        }
      } catch {
        // The request that asked for this connection reports why it failed.
      }

      if (connection === current) {
        connection = undefined
        serving = undefined
      }
    }

    void keep()

    return current
  }

  // Connects to the voice server an earlier run of Othrys left running. Starts none when there is none.
  const reconnect = () => {
    reconnection ??= (async () => {
      try {
        if (await findVoiceProcess()) {
          await managedUrl()
        }
      } catch (error) {
        log({
          operation: 'voice.process.reconnect',
          level: 'warn',
          error,
        })
      }
    })()

    return reconnection
  }

  // The running program serves the dictations under way before the installed one replaces it.
  const switchProgram = async ({
    path,
    signal,
  }: {
    path: string
    signal: AbortSignal
  }) => {
    const running = await findVoiceProcess()

    if (!running || running.program === await programChecksum({ path })) {
      return
    }

    const deadline = Date.now() + SWITCH_WAIT_MS

    while (dictations.active() && Date.now() < deadline) {
      await delay(
        SWITCH_POLL_MS,
        undefined,
        { signal },
      )
    }

    connection = undefined
    serving = undefined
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
    if (closing.signal.aborted) {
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

  const updateProgram = () => program.update({
    ready: async ({
      path,
      signal,
    }) => {
      await switchProgram({
        path,
        signal,
      })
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
    },
  })

  return {
    dictations,
    updateProgram,
    async resume() {
      await reconnect()
      await updateProgram()
    },
    async request({ ...input }: Parameters<typeof upstream>[0]) {
      if (closing.signal.aborted) {
        throw new Error('Voice server is stopped')
      }

      if (input.serverUrl) {
        return upstream(input)
      }

      await reconnect()
      await updateProgram()
      const dictating = input.path === '/voice/warm' || input.path === '/v1/audio/transcriptions'

      if (dictating && !serving) {
        await program.updated()
      }

      const found = await program.status()
      const earlierServes = serving !== undefined && (found.updating || await program.outdated())
      const server = earlierServes ? {
        ...found,
        installed: true,
      } : found

      if (input.path === '/voice/download') {
        program.download({
          ready: async ({
            path,
            signal,
          }) => {
            await switchProgram({
              path,
              signal,
            })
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
    // A restart keeps the voice server running with its model, for the next run of Othrys to find.
    async close({ restarting = false }: { restarting?: boolean } = {}) {
      closing.abort()
      await program.close()
      await connection?.catch(() => undefined)

      if (!restarting) {
        await stopVoiceProcess()
      }
    },
  }
}
