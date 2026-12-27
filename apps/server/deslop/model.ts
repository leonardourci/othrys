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

export interface DeslopProject {
  name: string
  titans: string[]
  uses: boolean
  on: boolean
  version?: string
  // The newer version an update would bring.
  update?: string
  // Whether GitHub asks for the deslop check before a merge; only read while the project is switched off.
  required: boolean
  // The task that is changing deslop in the project now.
  task?: {
    titan: string
    id: string
    title: string
  }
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
