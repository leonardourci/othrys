import { TranscriptionError } from './transcription-error.ts'
import { postAudio, readStatus, releaseLease, renewLease, startDownload, warmService, type VoiceModel, type VoiceStatus, type Warm } from './voice-api.ts'

export { TranscriptionError } from './transcription-error.ts'
export type { VoiceStatus, Warm } from './voice-api.ts'

const MOCK_DELAY_MS = 800
const MOCK_TEXT = 'This is a mocked transcription of what you said.'
const MOCK_MODEL: VoiceModel = {
  id: 'mock',
  name: 'Mock model',
  filename: 'mock.bin',
  bytes: 0,
  installed: true,
}
const MOCK_STATUS: VoiceStatus = {
  phase: 'ready',
  model: MOCK_MODEL,
  models: [MOCK_MODEL],
  downloadedBytes: 0,
  totalBytes: 0,
}

// Tests pick the mock with localStorage `othrys-voice` = `mock`; everything else talks to the server.
const mocked = () => localStorage.getItem('othrys-voice') === 'mock'

// Mic press: starts loading the model and takes a lease that keeps it loaded while the owner records.
export const warm = (): Promise<Warm> => mocked()
  ? Promise.resolve({
    lease: 'mock',
    status: MOCK_STATUS,
    phase: 'ready',
  })
  : warmService()

export const renew = ({ lease }: { lease: string }) =>
  mocked() ? Promise.resolve() : renewLease({ lease })

export const release = ({
  lease,
  discard,
}: {
  lease: string
  discard: boolean
}) => mocked() ? Promise.resolve() : releaseLease({
  lease,
  discard,
})

export const voiceStatus = (): Promise<VoiceStatus> =>
  mocked() ? Promise.resolve(MOCK_STATUS) : readStatus()

export const download = () => mocked() ? Promise.resolve() : startDownload()

// Audio in, text out: the one call the UI makes to turn a recording into words.
export async function transcribe({ audio }: { audio: Blob }): Promise<string> {
  if (!mocked()) {
    return postAudio({ audio })
  }

  await new Promise(resolve => setTimeout(
    resolve,
    MOCK_DELAY_MS,
  ))

  return MOCK_TEXT
}

export const failure = ({ error }: { error: unknown }) => error instanceof TranscriptionError ? error.failure : 'failed'
