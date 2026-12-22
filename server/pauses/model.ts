export interface Pause {
  id: string
  at: string
  actor: string
  reason: string
  ask?: {
    message: string
    text: string
  }
}

export interface InterruptedWork {
  id: string
  jobs: string[]
}

export type PauseScope = { task: string } | { project: string } | { titan: true }
