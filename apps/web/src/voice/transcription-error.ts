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
