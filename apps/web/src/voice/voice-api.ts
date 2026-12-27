import type { VoiceStatus } from '#voice/model.ts'
import { TranscriptionError } from './transcription-error.ts'

export type Warm = {
  status: VoiceStatus
  phase: 'loading' | 'ready' | 'missing' | 'unloaded'
}

type Cancellable = { signal?: AbortSignal }

const token = () => document.querySelector<HTMLMetaElement>('meta[name=othrys-token]')?.content ?? ''

function failureOf({ status }: { status: number }) {
  if (status === 409) {
    return 'model-missing'
  }

  return status >= 500 ? 'unavailable' : 'failed'
}

async function call({
  path,
  method = 'POST',
  body,
  signal,
}: {
  path: string
  method?: string
  body?: BodyInit | object
} & Cancellable) {
  const multipart = body instanceof FormData
  let response: Response

  try {
    response = await fetch(
      `/api/voice/${path}`,
      {
        method,
        signal,
        headers: {
          authorization: `Bearer ${token()}`,
          ...body && !multipart ? { 'content-type': 'application/json' } : {},
        },
        body: !body || multipart ? body : JSON.stringify(body),
      },
    )
  } catch {
    throw new TranscriptionError({
      failure: 'unavailable',
      message: 'The voice server is unavailable.',
    })
  }

  const answer = await response.json().catch(() => ({}))

  if (!response.ok) {
    throw new TranscriptionError({
      failure: failureOf({ status: response.status }),
      message: answer.error ?? 'The voice server is unavailable.',
    })
  }

  return answer
}

export const warmService = ({ lease }: { lease: string }): Promise<Warm> => call({
  path: 'warm',
  body: { lease },
})

export const releaseLease = ({
  lease,
  discard,
}: {
  lease: string
  discard: boolean
}) => call({
  path: 'warm',
  body: {
    lease,
    release: true,
    ...discard ? { discard } : {},
  },
})

export const readStatus = ({ signal }: Cancellable = {}): Promise<VoiceStatus> => call({
  path: 'status',
  method: 'GET',
  signal,
})

export const startDownload = ({ signal }: Cancellable = {}): Promise<VoiceStatus> => call({
  path: 'download',
  signal,
})

export const deleteModel = ({ signal }: Cancellable = {}): Promise<VoiceStatus> => call({
  path: 'model',
  method: 'DELETE',
  signal,
})

function audioContainer({ audio }: { audio: Blob }) {
  if (audio.type.includes('mp4')) {
    return 'mp4'
  }

  if (audio.type.includes('ogg')) {
    return 'ogg'
  }

  return 'webm'
}

export async function postAudio({ audio }: { audio: Blob }): Promise<string> {
  const form = new FormData()
  form.append(
    'audio',
    audio,
    `recording.${audioContainer({ audio })}`,
  )
  const { text } = await call({
    path: 'transcribe',
    body: form,
  })

  if (typeof text !== 'string') {
    throw new TranscriptionError({
      failure: 'failed',
      message: 'The audio service returned an invalid transcript.',
    })
  }

  return text
}
