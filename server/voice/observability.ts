import { logAt } from '#core/diagnostics.ts'
import type { LogLine } from '#core/log-line.ts'
import { VOICE_MODEL } from './model.ts'

const MAX_EVENT_CHARS = 4096
const MAX_MEASUREMENT = 1_000_000_000_000
const MAX_CLOCK_LEAD_MS = 60_000
const OPERATIONS = new Set([
  'voice.server.start',
  'voice.server.stop',
  'voice.model.download.start',
  'voice.model.download.end',
  'voice.model.verify',
  'voice.model.load.start',
  'voice.model.load.end',
  'voice.model.unload',
  'voice.transcription',
  'voice.error',
])
const NUMBERS = [
  'pid',
  'ms',
  'bytes',
  'audioSeconds',
  'decodeMs',
  'inferenceMs',
] as const
// The program sends no text of a dictation; a value of any other shape is dropped all the same.
const WORDS = {
  action: /^[a-z_]{1,32}$/,
  code: /^[A-Z0-9_]{1,64}$/,
  name: /^\d+\.\d+\.\d+$/,
} as const

function readEvent({ line }: { line: string }): Record<string, unknown> | undefined {
  if (line.length > MAX_EVENT_CHARS) {
    return undefined
  }

  try {
    const parsed: unknown = JSON.parse(line)
    const isObject = typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)

    return isObject ? parsed as Record<string, unknown> : undefined
  } catch {
    return undefined
  }
}

function eventTime({ value }: { value: unknown }): string | undefined {
  const time = typeof value === 'string' ? Date.parse(value) : NaN

  return time <= Date.now() + MAX_CLOCK_LEAD_MS ? new Date(time).toISOString() : undefined
}

// Writes a line of the voice server into Othrys's logs, at the time and with the process id it carries.
export function observeVoiceLine({ line }: { line: string }): void {
  const event = readEvent({ line })
  const operation = event?.operation

  if (!event || typeof operation !== 'string' || !OPERATIONS.has(operation)) {
    return
  }

  const fields: Pick<LogLine, 'name' | 'action' | 'code' | (typeof NUMBERS)[number]> = { name: VOICE_MODEL }

  for (const key of NUMBERS) {
    const value = event[key]

    if (typeof value === 'number' && value >= 0 && value <= MAX_MEASUREMENT) {
      fields[key] = value
    }
  }

  for (const key of [
    'action',
    'code',
    'name',
  ] as const) {
    const value = event[key]

    if (typeof value === 'string' && WORDS[key].test(value)) {
      fields[key] = value
    }
  }

  const at = eventTime({ value: event.at })
  const described = {
    operation,
    provider: 'voice-server',
    ...fields,
  }

  if (event.level === 'error') {
    logAt({
      at,
      line: {
        ...described,
        level: 'error',
        error: undefined,
      },
    })
  } else if (event.level === 'warn') {
    logAt({
      at,
      line: {
        ...described,
        level: 'warn',
      },
    })
  } else {
    logAt({
      at,
      line: described,
    })
  }
}
