import type { WaitingChange } from '#github/file-change.ts'
import type { RecordedCheck } from './review-record.ts'
import type { ReviewQuestion } from './open-questions.ts'

export interface PageReview {
  run?: string
  name: string
  state: 'running' | 'passed' | 'earlier' | 'failed' | 'stopped' | 'pending' | 'none'
  step?: string
  failure?: string
  questions?: {
    open: number
    blockers: number
  }
  head?: string
  newest?: string
  at?: string
}

export interface DeslopConfigFile {
  path: string
  inRepository: boolean
}

export interface DeslopProject {
  name: string
  titans: string[]
  config?: DeslopConfigFile
  on: boolean
  version?: string
  update?: string
  task?: {
    titan: string
    id: string
    title: string
  }
}

export interface DeslopProjectDetails {
  config?: DeslopConfigFile
  required: boolean
  last?: PageReview
}

export interface DeslopOverview {
  newest?: string
  projects: DeslopProject[]
  titans: {
    id: string
    on: boolean
  }[]
}

export interface EarlierReview {
  run: string
  state: 'passed' | 'failed' | 'stopped' | 'pending'
  head?: string
  at: string
}

export interface ReviewDetails {
  questions: Pick<ReviewQuestion, 'tag' | 'file' | 'question' | 'recommendation' | 'answer'>[]
  findings: string[]
  checks: RecordedCheck[]
  earlier: EarlierReview[]
}

export interface ConfigurationError {
  path: string
  message: string
  line?: number
  column?: number
}

export interface ConfigurationFile {
  path: string
  scope: 'project' | 'machine' | 'person'
  exists: boolean
  active: boolean
  sha256: string | null
  text: string | null
  value?: Record<string, unknown>
  errors: ConfigurationError[]
}

export interface ConfigurationField {
  title?: string
  description?: string
  type?: string
  enum?: string[]
  default?: unknown
  choices?: string[]
  properties?: Record<string, ConfigurationField>
  items?: ConfigurationField
  required?: string[]
  additionalProperties?: ConfigurationField | boolean
  'x-deslop-group'?: string
  'x-deslop-allow-other'?: boolean
}

export type WaitingConfiguration = Pick<WaitingChange, 'url' | 'number' | 'text' | 'sha256'> & Pick<ConfigurationFile, 'errors'>

export type DeslopConfiguration = {
  state: 'too-old'
} | {
  state: 'valid' | 'invalid' | 'missing'
  version: string
  files: ConfigurationFile[]
  effective: Record<string, unknown> | null
  sources: Record<string, {
    scope: string
    path?: string
  }>
  schemas: Record<'project' | 'person', ConfigurationField>
  waiting?: WaitingConfiguration
  waitingUnknown?: boolean
}

export type ReadConfiguration = Exclude<DeslopConfiguration, { state: 'too-old' }>

export interface SetUpProposal {
  configuration: ReadConfiguration
  text: string
  reasons: {
    path: string
    value: unknown
    because: string
  }[]
  warnings: string[]
  addsToPackageJson: boolean
}

export interface ConfigurationCheck {
  valid: boolean
  text: string
  errors: ConfigurationError[]
}
