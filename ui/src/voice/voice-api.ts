import { TranscriptionError } from './transcription-error.ts'

type VoicePhaseOnServer = 'loading' | 'ready' | 'missing' | 'unloaded'

export type VoiceModel = {
  id: string
  name: string
  filename: string
  bytes: number
  installed: boolean
  // False until the native program can inspect the shared cache, so `installed` may be a guess.
  checked?: boolean
  license?: string
}

// The voice program itself, installed on first use before the model.
export type VoiceServer = {
  installed: boolean
  available: boolean
  phase: string
  bytes: number
  downloadedBytes: number
  version?: string
  license?: string
  error?: string
}

export type VoiceStatus = {
  phase: VoicePhaseOnServer | 'downloading' | 'verifying' | 'error'
  server?: VoiceServer
  model: VoiceModel
  models: VoiceModel[]
  downloadedBytes: number
  totalBytes: number
  error?: string
}

// First use needs the voice program and the model; either may already be there.
export const isUsable = ({ status }: { status: VoiceStatus }) =>
  status.model.installed && (status.server?.installed ?? true)

// Bytes fetched and bytes to fetch across the program and the model, counting the program only while it is missing.
export function downloadProgress({ status }: { status: VoiceStatus }) {
  const program = status.server && !status.server.installed ? status.server : undefined

  return {
    downloaded: (program?.downloadedBytes ?? 0) + status.downloadedBytes,
    total: (program?.bytes ?? 0) + status.totalBytes,
  }
}

export type Warm = {
  lease: string
  status: VoiceStatus
  phase: VoicePhaseOnServer
}

const token = () => document.querySelector<HTMLMetaElement>('meta[name=othrys-token]')?.content ?? ''

async function call({
  path,
  method = 'POST',
  body,
}: {
  path: string
  method?: string
  body?: BodyInit | object
}) {
  const multipart = body instanceof FormData
  let response: Response

  try {
    response = await fetch(
      `/api/voice/${path}`,
      {
        method,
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
      message: 'The audio service could not be reached.',
    })
  }

  if (!response.ok) {
    throw new TranscriptionError({
      failure: response.status === 409 ? 'model-missing' : response.status >= 500 ? 'unavailable' : 'failed',
      message: `Voice request failed (${response.status}).`,
    })
  }

  return response.json()
}

export const warmService = (): Promise<Warm> => call({
  path: 'warm',
  body: {},
})

export const renewLease = ({ lease }: { lease: string }) => call({
  path: 'warm',
  body: { lease },
})

// `discard` tells the server nobody will transcribe, so it can unload the model at once.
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

export const readStatus = (): Promise<VoiceStatus> => call({
  path: 'status',
  method: 'GET',
})

export const startDownload = () => call({
  path: 'download',
  body: {},
})

export async function postAudio({ audio }: { audio: Blob }): Promise<string> {
  const form = new FormData()
  form.append(
    'audio',
    audio,
    'recording.webm',
  )
  const { text } = await call({
    path: 'transcribe',
    body: form,
  })

  return String(text)
}
