import type { IncomingMessage, ServerResponse } from 'node:http'
import { log } from '#core/diagnostics.ts'
import { readBytes, reply } from '#core/server-http.ts'
import { readSettings } from '#settings/store.ts'
import { isVoiceStatus } from './model.ts'
import type { createVoiceService } from './service.ts'

const MAX_AUDIO_BYTES = 64 * 1024 * 1024
const MAX_CONTROL_BYTES = 4096

class VoiceInputError extends Error {
  status: number
  constructor({
    status,
    message,
  }: {
    status: number
    message: string
  }) {
    super(message)
    this.status = status
  }
}

async function voiceBytes({
  req,
  limit,
}: {
  req: IncomingMessage
  limit: number
}) {
  try {
    return await readBytes({
      req,
      limit,
    })
  } catch {
    throw new VoiceInputError({
      status: 413,
      message: 'Voice request is too large or incomplete.',
    })
  }
}

const ROUTES: Record<string, {
  method: string
  upstream: string
}> = {
  status: {
    method: 'GET',
    upstream: '/voice/status',
  },
  warm: {
    method: 'POST',
    upstream: '/voice/warm',
  },
  download: {
    method: 'POST',
    upstream: '/voice/download',
  },
  model: {
    method: 'DELETE',
    upstream: '/voice/model',
  },
  transcribe: {
    method: 'POST',
    upstream: '/v1/audio/transcriptions',
  },
}

export async function voiceRoute({
  req,
  res,
  path,
  service,
}: {
  req: IncomingMessage
  res: ServerResponse
  path: string
  service: ReturnType<typeof createVoiceService>
}): Promise<void> {
  const name = path.slice('/api/voice/'.length)
  const route = Object.hasOwn(
    ROUTES,
    name,
  ) ? ROUTES[name] : undefined

  if (!route) {
    return reply({
      res,
      status: 404,
      body: { error: 'voice route not found' },
    })
  }

  if (req.method !== route.method) {
    return reply({
      res,
      status: 405,
      body: { error: 'method not allowed' },
    })
  }

  const controller = new AbortController()

  const disconnected = () => {
    if (!res.writableEnded) {
      controller.abort()
    }
  }

  res.once(
    'close',
    disconnected,
  )
  const transcribed = path.endsWith('/transcribe') ? service.dictations.transcribing() : undefined

  try {
    const settings = readSettings().settings.voice
    let body: FormData | string | undefined
    let releasing = false

    if (path.endsWith('/transcribe')) {
      const type = req.headers['content-type'] ?? ''

      if (!type.startsWith('multipart/form-data;')) {
        return reply({
          res,
          status: 415,
          body: { error: 'audio must be a multipart file' },
        })
      }

      const bytes = await voiceBytes({
        req,
        limit: MAX_AUDIO_BYTES,
      })
      const form = await new Request(
        'http://localhost',
        {
          method: 'POST',
          headers: { 'content-type': type },
          body: new Uint8Array(bytes),
        },
      ).formData()
        .catch(() => {
          throw new VoiceInputError({
            status: 400,
            message: 'Invalid multipart recording.',
          })
        })
      const audio = form.get('file') ?? form.get('audio')

      if (!(audio instanceof Blob) || !audio.size) {
        return reply({
          res,
          status: 400,
          body: { error: 'an audio file is required' },
        })
      }

      body = new FormData()
      body.set(
        'file',
        audio,
        audio.name,
      )
      body.set(
        'model',
        settings.model,
      )
      body.set(
        'response_format',
        'json',
      )

      if (settings.language !== 'auto') {
        body.set(
          'language',
          settings.language,
        )
      }
    } else if (path.endsWith('/warm')) {
      const bytes = await voiceBytes({
        req,
        limit: MAX_CONTROL_BYTES,
      })
      let parsed: unknown

      try {
        parsed = JSON.parse(bytes.toString() || '{}')
      } catch {
        throw new VoiceInputError({
          status: 400,
          message: 'Invalid recording lease.',
        })
      }

      const input = parsed as {
        lease?: unknown
        release?: unknown
        discard?: unknown
      }

      if (typeof input !== 'object' || input === null || Array.isArray(input) || (input.lease !== undefined && typeof input.lease !== 'string') || (input.release !== undefined && typeof input.release !== 'boolean') || (input.discard !== undefined && typeof input.discard !== 'boolean')) {
        return reply({
          res,
          status: 400,
          body: { error: 'invalid recording lease' },
        })
      }

      if (typeof input.lease === 'string' && input.release === true) {
        releasing = true
        service.dictations.recorded({
          lease: input.lease,
          discarded: input.discard === true,
        })
      }

      body = JSON.stringify({
        lease: input.lease,
        release: input.release,
        discard: input.discard,
        idleUnload: settings.idleUnload,
      })
    }

    const managedStatus = !settings.serverUrl && route.upstream === '/voice/status'
    const result = await service.request({
      serverUrl: settings.serverUrl,
      path: route.upstream,
      idleUnload: managedStatus ? settings.idleUnload : undefined,
      method: route.method,
      body,
      signal: controller.signal,
    })

    if (settings.serverUrl && result.status === 404 && route.upstream !== '/v1/audio/transcriptions') {
      return reply({
        res,
        status: 200,
        body: {
          phase: 'unloaded',
          model: {
            id: settings.model,
            name: settings.model,
            filename: '',
            bytes: 0,
            installed: true,
          },
          models: [],
          downloadedBytes: 0,
          totalBytes: 0,
          capabilities: {
            warm: false,
            download: false,
            delete: false,
          },
        },
      })
    }

    if (!path.endsWith('/transcribe') && result.status === 200 && !isVoiceStatus({ value: result.body })) {
      return reply({
        res,
        status: 502,
        body: {
          error: 'The voice server returned an invalid status.',
          code: 'VOICE_UNAVAILABLE',
        },
      })
    }

    const lease = path.endsWith('/warm') && result.status === 200 && !releasing ? (result.body as { lease?: unknown }).lease : undefined

    if (typeof lease === 'string') {
      service.dictations.recording({ lease })
    }

    if (path.endsWith('/transcribe') && result.status === 200 && typeof (result.body as { text?: unknown })?.text !== 'string') {
      return reply({
        res,
        status: 502,
        body: {
          error: 'voice server returned no text',
          code: 'VOICE_UNAVAILABLE',
        },
      })
    }

    reply({
      res,
      ...result,
    })
  } catch (error) {
    if (!(error instanceof VoiceInputError)) {
      log({
        operation: 'voice.request.error',
        action: route.upstream,
        level: 'error',
        error: undefined,
        code: 'VOICE_UNAVAILABLE',
      })
    }

    if (!res.destroyed && !res.writableEnded) {
      reply({
        res,
        status: error instanceof VoiceInputError ? error.status : 503,
        body: {
          error: error instanceof VoiceInputError ? error.message : 'The voice server is unavailable.',
          code: 'VOICE_UNAVAILABLE',
        },
      })
    }
  } finally {
    transcribed?.()
    res.off(
      'close',
      disconnected,
    )
  }
}
