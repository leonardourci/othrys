export const VOICE_MODEL = 'cohere-transcribe-2.0'
export const VOICE_IDLE_OPTIONS = [
  'immediately',
  'sec15',
  'min2',
  'min5',
  'min10',
  'min15',
  'hour1',
  'never',
] as const
export type VoiceIdle = (typeof VOICE_IDLE_OPTIONS)[number]

export interface VoiceSettings {
  serverUrl: string
  model: string
  language: string
  idleUnload: VoiceIdle
}

export const DEFAULT_VOICE: VoiceSettings = {
  serverUrl: '',
  model: VOICE_MODEL,
  language: 'auto',
  idleUnload: 'min5',
}

interface VoiceModel {
  id: string
  name: string
  filename: string
  bytes: number
  installed: boolean
  checked?: boolean
  license?: string
}

export interface VoiceServerStatus {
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

export interface VoiceStatus {
  phase: 'missing' | 'downloading' | 'verifying' | 'loading' | 'ready' | 'unloaded' | 'error'
  server?: VoiceServerStatus
  model: VoiceModel
  models: VoiceModel[]
  downloadedBytes: number
  totalBytes: number
  error?: string
  lease?: string
  capabilities?: {
    warm: boolean
    download: boolean
    delete: boolean
  }
}

function record({ value }: { value: unknown }): Record<string, unknown> | undefined {
  if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
    return value as Record<string, unknown>
  }

  return undefined
}

function voiceModel({ value }: { value: unknown }): boolean {
  const model = record({ value })

  if (!model) {
    return false
  }

  const names = typeof model.id === 'string' && typeof model.name === 'string' && typeof model.filename === 'string'

  const license = model.license === undefined || typeof model.license === 'string'

  const checked = model.checked === undefined || typeof model.checked === 'boolean'

  return names && license && checked && typeof model.bytes === 'number' && Number.isFinite(model.bytes) && typeof model.installed === 'boolean'
}

export function isVoiceStatus({ value }: { value: unknown }): boolean {
  const status = record({ value })

  if (!status || !voiceModel({ value: status.model }) || !Array.isArray(status.models)) {
    return false
  }

  if (!status.models.every(model => voiceModel({ value: model }))) {
    return false
  }

  const phases = [
    'missing',
    'downloading',
    'verifying',
    'loading',
    'ready',
    'unloaded',
    'error',
  ]
  const counts = typeof status.downloadedBytes === 'number' && Number.isFinite(status.downloadedBytes) &&
    typeof status.totalBytes === 'number' && Number.isFinite(status.totalBytes)

  if (typeof status.phase !== 'string' || !phases.includes(status.phase) || !counts) {
    return false
  }

  if (status.server !== undefined) {
    const server = record({ value: status.server })

    if (!server || typeof server.installed !== 'boolean' || typeof server.available !== 'boolean' || typeof server.phase !== 'string') {
      return false
    }

    if (typeof server.bytes !== 'number' || !Number.isFinite(server.bytes) || typeof server.downloadedBytes !== 'number' || !Number.isFinite(server.downloadedBytes)) {
      return false
    }

    if (server.updating !== undefined && typeof server.updating !== 'boolean') {
      return false
    }

    if ([
      'version',
      'license',
      'error',
    ].some(field => server[field] !== undefined && typeof server[field] !== 'string')) {
      return false
    }
  }

  if (status.capabilities !== undefined) {
    const capabilities = record({ value: status.capabilities })

    if (!capabilities) {
      return false
    }

    const warm = typeof capabilities.warm === 'boolean'
    const download = typeof capabilities.download === 'boolean'
    const remove = typeof capabilities.delete === 'boolean'

    if (!warm || !download || !remove) {
      return false
    }
  }

  return status.error === undefined || typeof status.error === 'string'
}
