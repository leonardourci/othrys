import { connectProgram } from '#programs/programs.service.ts'
import { TitanError } from '#store/errors.ts'
import { trackDictations } from './dictations.ts'
import { VOICE_MODEL, type VoiceStatus } from './model.ts'
import { observeVoiceLine } from './observability.ts'
import { copyVoiceProgramIntoHome, hasVoiceProgram, removeProgramsDownloadedUpToVersion05 } from './program.ts'

const REQUEST_TIMEOUT_MS = 120_000
const MAX_REPLY_BYTES = 1024 * 1024
const TRANSCRIPTIONS = '/v1/audio/transcriptions'

function withoutProgram(): VoiceStatus {
  const model = {
    id: VOICE_MODEL,
    name: 'Cohere Transcribe 2 (Q8)',
    filename: 'cohere-transcribe-2.0-Q8_0.gguf',
    bytes: 2352361856,
    license: 'Apache-2.0',
    installed: false,
  }

  return {
    phase: 'missing',
    model,
    models: [model],
    downloadedBytes: 0,
    totalBytes: model.bytes,
    error: `This Othrys build has no voice server for ${process.platform} ${process.arch}.`,
    capabilities: {
      warm: false,
      download: false,
      delete: false,
    },
  }
}

export type VoiceService = ReturnType<typeof createVoiceService>

export function createVoiceService() {
  const dictations = trackDictations()
  const server = connectProgram({
    name: 'voice',
    eventsPath: '/voice/events',
    observe: observeVoiceLine,
    install: copyVoiceProgramIntoHome,
    started: removeProgramsDownloadedUpToVersion05,
  })
  let closed = false

  return {
    dictations,
    resume: server.reconnect,
    async request({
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
    }) {
      if (closed) {
        throw new Error('Voice server is stopped')
      }

      if (!serverUrl && !hasVoiceProgram()) {
        const status = withoutProgram()

        return {
          status: path === TRANSCRIPTIONS ? 503 : 200,
          body: {
            ...status,
            status,
            code: 'VOICE_UNAVAILABLE',
          },
        }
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
    },
    async close({ restarting }: { restarting?: boolean } = {}) {
      closed = true
      await server.close({ restarting })
    },
  }
}
