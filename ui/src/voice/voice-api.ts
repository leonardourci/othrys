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

// Bytes fetched and bytes to fetch across the program and the model. The program counts for the whole download when
// it was missing at the start, so its bytes stay in once it is installed instead of progress dropping back.
export function downloadProgress({
  status,
  withProgram,
}: {
  status: VoiceStatus
  withProgram: boolean
}) {
  const program = withProgram ? status.server : undefined
  const fetched = program ? program.installed ? program.bytes : program.downloadedBytes : 0

  return {
    downloaded: fetched + status.downloadedBytes,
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
