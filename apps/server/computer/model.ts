// The name agents see in front of its tools, by which a transcript shows that a turn controlled the computer.
export const COMPUTER_SERVER = 'computer'
export const COMPUTER_KEY = 'OTHRYS_COMPUTER_KEY'

export const PASSWORDS = 'passwords'
export const BANKS = 'banks'

export const DEFAULT_NEVER_OPEN = [
  PASSWORDS,
  BANKS,
]

// What the owner decides on, by kind, so that a yes can end before one of them.
export const OWNER_KINDS = [
  'paying',
  'sending',
  'deleting',
  'joining',
  'accepting',
] as const

export type OwnerKind = (typeof OWNER_KINDS)[number]

// A yes to every press of a task, or to every press but one kind.
export interface WideYes {
  until?: OwnerKind
  quote: string
}

// owner: they took the window over, and the agent waits without seeing it. rests: it has no window, but a yes to more than one press still stands.
export type ComputerPhase = 'works' | 'asks' | 'waits' | 'owner' | 'stopped' | 'rests'

// Who controls what, as the page shows it. The line is made of the step and the window's own labels.
export interface ComputerUse {
  titanId: string
  task: string
  title: string
  app?: string
  icon?: string
  phase: ComputerPhase
  line?: string
  // The button that needs the owner's yes.
  asks?: string
  waitsFor?: {
    titanId: string
    task: string
    title: string
  }
  yes?: WideYes
}

export type ComputerPicture = {
  picture: Buffer
} | {
  missing: 'locked' | 'none'
}
