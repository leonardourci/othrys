// What the owner does about one task's use of the computer; an agent may only stop one.
export const TASK_ACTIONS = [
  'stop',
  'go-on',
  'take-over',
  'show',
  'give-back',
  'take-yes-back',
] as const

export type TaskAction = (typeof TASK_ACTIONS)[number]
