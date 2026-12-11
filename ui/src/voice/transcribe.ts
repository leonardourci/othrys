export type TranscriptionFailure = 'unavailable' | 'model-missing' | 'failed'

export class TranscriptionError extends Error {
  readonly failure: TranscriptionFailure

  constructor({
    failure,
    message,
  }: {
    failure: TranscriptionFailure
    message: string
  }) {
    super(message)
    this.failure = failure
  }
}

const MOCK_DELAY_MS = 800
const MOCK_TEXT = 'This is a mocked transcription of what you said.'

// `model-missing`: the speech model is not installed yet; the service may fetch it, reporting through `starting`, when
// the clip is retried.
// The one place the audio service plugs in: audio in, text out. `starting` tells the UI the service is warming up.
// Today it answers with a fixed sentence after a short delay; the real service replaces this body only.
export async function transcribe({
  audio,
  starting,
}: {
  audio: Blob
  starting(): void
}): Promise<string> {
  void audio
  void starting
  await new Promise(resolve => setTimeout(
    resolve,
    MOCK_DELAY_MS,
  ))

  return MOCK_TEXT
}
