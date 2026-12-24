import { TranscriptionError } from './transcription-error.ts'

type VoicePhaseOnServer = 'loading' | 'ready' | 'missing' | 'unloaded'

export type VoiceModel = {
  id: string
  name: string
  filename: string
  bytes: number
  installed: boolean
  checked?: boolean
  license?: string
}

export type VoiceServer = {
  installed: boolean
  available: boolean
  phase: string
  bytes: number
  downloadedBytes: number
  updating?: boolean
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

export const isUsable = ({ status }: { status: VoiceStatus }) =>
  status.model.installed && (status.server?.installed ?? true)

export function downloadProgress({
  status,
  withProgram,
}: {
  status: VoiceStatus
  withProgram: boolean
}) {
  if (status.server?.updating) {
    return {
      downloaded: status.server.downloadedBytes,
      total: status.server.bytes,
    }
  }

  const program = withProgram ? status.server : undefined
  let programBytes = 0

  if (program) {
    programBytes = program.installed ? program.bytes : program.downloadedBytes
  }

  return {
    downloaded: programBytes + status.downloadedBytes,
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
