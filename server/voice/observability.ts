import { log } from '#core/diagnostics.ts'
import { VOICE_MODEL } from './model.ts'

const MAX_EVENT_CHARS = 4096
const MAX_MEASUREMENT = 1_000_000_000

function measurement({ value }: { value: unknown }): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= MAX_MEASUREMENT) {
    return value
  }

  return undefined
}

export function observeVoiceLine({
  line,
}: {
  line: string
}) {
  if (line.length > MAX_EVENT_CHARS) {
    return
  }

  let event: Record<string, unknown>

  try {
    const parsed: unknown = JSON.parse(line)

    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return
    }

    event = parsed as Record<string, unknown>
  } catch {
    return
  }

  const duration = measurement({ value: event.ms })
  const audioSeconds = measurement({ value: event.audioSeconds })
  const decodeMs = measurement({ value: event.decodeMs })
  const inferenceMs = measurement({ value: event.inferenceMs })

  switch (event.operation) {
    case 'voice.model.load.start':
      log({
        operation: 'voice.model.load.start',
        name: VOICE_MODEL,
        provider: 'voice-server',
      })
      break
    case 'voice.model.load.end':
      if (duration !== undefined) {
        log({
          operation: 'voice.model.load.end',
          name: VOICE_MODEL,
          provider: 'voice-server',
          ms: duration,
        })
      }

      break
    case 'voice.model.unload':
      if (typeof event.action === 'string' && [
        'idle_policy',
        'discard',
        'delete',
        'cancelled',
        'error',
      ].includes(event.action)) {
        log({
          operation: 'voice.model.unload',
          name: VOICE_MODEL,
          provider: 'voice-server',
          action: event.action,
        })
      }

      break
    case 'voice.transcription':
      if (audioSeconds !== undefined && decodeMs !== undefined && inferenceMs !== undefined) {
        log({
          operation: 'voice.transcription',
          name: VOICE_MODEL,
          provider: 'voice-server',
          audioSeconds,
          decodeMs,
          inferenceMs,
          ms: decodeMs + inferenceMs,
        })
      }

      break
    case 'voice.error':
      if (typeof event.action === 'string' && [
        'verify',
        'load',
        'download',
        'transcribe',
      ].includes(event.action)) {
        log({
          operation: 'voice.error',
          name: VOICE_MODEL,
          provider: 'voice-server',
          action: event.action,
          level: 'error',
          code: 'VOICE_ENGINE_FAILED',
          error: undefined,
        })
      }

      break
  }
}
