export const VOICE_MODEL = 'cohere-transcribe-2.0'
export const VOICE_IDLE_OPTIONS = [
  'never',
  'immediately',
  'sec15',
  'min2',
  'min5',
  'min10',
  'min15',
  'hour1',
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

export interface VoiceModel {
  id: string
  name: string
  filename: string
  bytes: number
  installed: boolean
  license?: string
}

export interface VoiceStatus {
  phase: 'missing' | 'downloading' | 'verifying' | 'loading' | 'ready' | 'unloaded' | 'error'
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
