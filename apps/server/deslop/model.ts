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
