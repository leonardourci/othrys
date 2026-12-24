import { setTimeout as delay } from 'node:timers/promises'
import { connectProgram } from '#programs/programs.service.ts'
import { TitanError } from '#store/errors.ts'
import { trackDictations } from './dictations.ts'
import { isVoiceStatus, VOICE_MODEL, type VoiceStatus } from './model.ts'
import { observeVoiceLine } from './observability.ts'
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

export type VoiceService = ReturnType<typeof createVoiceService>

export function createVoiceService({ ...options }: VoiceProgramOptions = {}) {
  const program = voiceProgram(options)
  const dictations = trackDictations()
  const server = connectProgram({
    name: 'voice',
    apiVersion: VOICE_API_VERSION,
    eventsPath: '/voice/events',
    observe: observeVoiceLine,
    installed: program.path,
    handOver: async ({ url: earlier }) => await isDownloadingModel({ url: earlier })
      ? ({ url }) => fetch(
        `${url}/voice/download`,
        { method: 'POST' },
      )
      : undefined,
  })
  let closed = false

  // Dictations under way end on the running program, for as long as SWITCH_WAIT_MS allows.
  const dictationsEnd = async ({ signal }: { signal: AbortSignal }) => {
    const deadline = Date.now() + SWITCH_WAIT_MS

    while (dictations.active() && Date.now() < deadline) {
      await delay(
        SWITCH_POLL_MS,
        undefined,
        { signal },
      )
    }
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
    if (closed) {
      throw new Error('voice server is stopped')
    }

    const headers: Record<string, string> = {}

    if (typeof body === 'string') {
      headers['content-type'] = 'application/json'
    }

    if (idleUnload && !serverUrl) {
      headers['x-othrys-idle-unload'] = idleUnload
    }

    const base = serverUrl || await server.url()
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
      await server.replace({
        path,
        idle: () => dictationsEnd({ signal }),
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
      await server.reconnect()
      await updateProgram()
    },
    async request({ ...input }: Parameters<typeof upstream>[0]) {
      if (closed) {
        throw new Error('Voice server is stopped')
      }

      if (input.serverUrl) {
        return upstream(input)
      }

      await server.reconnect()
      await updateProgram()
      const dictating = input.path === '/voice/warm' || input.path === '/v1/audio/transcriptions'

      if (dictating && !server.isServing()) {
        await program.updated()
      }

      const found = await program.status()
      const earlierServes = server.isServing() && (found.updating || await program.outdated())
      const installation = earlierServes ? {
        ...found,
        installed: true,
      } : found

      if (input.path === '/voice/download') {
        program.download({
          ready: async ({
            path,
            signal,
          }) => {
            await server.replace({
              path,
              idle: () => dictationsEnd({ signal }),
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

      if (!installation.installed) {
        const phase = installation.phase === 'downloading' || installation.phase === 'verifying' || installation.phase === 'error' ? installation.phase : 'missing'
        const status = {
          ...missingStatus(),
          phase,
          server: installation,
          error: installation.error,
          capabilities: {
            warm: false,
            download: installation.available,
            delete: false,
          },
        }

        if (input.path === '/v1/audio/transcriptions') {
          return {
            status: installation.available ? 409 : 503,
            body: {
              ...status,
              error: installation.error ?? 'Download the voice model first.',
              code: installation.available ? 'MODEL_MISSING' : 'VOICE_UNAVAILABLE',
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
          server: installation,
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
                server: installation,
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
    async close({ restarting }: { restarting?: boolean } = {}) {
      closed = true
      await Promise.all([
        program.close(),
        server.close({ restarting }),
      ])
    },
  }
}
