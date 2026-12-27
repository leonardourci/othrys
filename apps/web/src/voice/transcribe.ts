import type { VoiceStatus } from '#voice/model.ts'
import { TranscriptionError } from './transcription-error.ts'
import { postAudio, readStatus, releaseLease, startDownload, warmService, type Warm } from './voice-api.ts'

export { TranscriptionError } from './transcription-error.ts'

const LEASE_RENEWAL_MS = 20_000
const MOCK_DELAY_MS = 800
const MOCK_TEXT = 'This is a mocked transcription of what you said.'
const MOCK_MODEL: VoiceStatus['model'] = {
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

const mocked = () => localStorage.getItem('othrys-voice') === 'mock'

const warm = ({ lease }: { lease: string }): Promise<Warm> => mocked()
  ? Promise.resolve({
    status: MOCK_STATUS,
    phase: 'ready',
  })
  : warmService({ lease })

export type ModelHold = { release({ discard }: { discard: boolean }): void }

export function holdModel({
  answered,
  unanswered,
}: {
  answered({ warm }: { warm: Warm }): void
  unanswered(): void
}): ModelHold {
  const lease = crypto.randomUUID()
  let held = true

  const ask = async () => {
    try {
      const answer = await warm({ lease })

      if (held) {
        answered({ warm: answer })
      }
    } catch {
      if (held) {
        unanswered()
      }
    }
  }

  const asked = ask()
  const renewer = setInterval(
    ask,
    LEASE_RENEWAL_MS,
  )

  return {
    release({ discard }) {
      held = false
      clearInterval(renewer)

      if (!mocked()) {
        void asked.then(() => releaseLease({
          lease,
          discard,
        })).catch(() => undefined)
      }
    },
  }
}

export const voiceStatus = (): Promise<VoiceStatus> =>
  mocked() ? Promise.resolve(MOCK_STATUS) : readStatus()

export const download = () => mocked() ? Promise.resolve() : startDownload()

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
