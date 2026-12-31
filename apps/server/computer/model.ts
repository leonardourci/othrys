// KEEP: The name agents see in front of its tools, by which a transcript shows that a turn controlled the computer.
export const COMPUTER_SERVER = 'computer'
export const COMPUTER_KEY = 'OTHRYS_COMPUTER_KEY'

export const PASSWORDS = 'passwords'
export const BANKS = 'banks'

export const DEFAULT_NEVER_OPEN = [
  PASSWORDS,
  BANKS,
]

export interface BrowserProfiles {
  app: string
  profiles: {
    id: string
    name: string
  }[]
}

export const OWNER_KINDS = [
  'paying',
  'sending',
  'deleting',
  'joining',
  'accepting',
] as const

export type OwnerKind = (typeof OWNER_KINDS)[number]

export interface WideYes {
  // KEEP: The kinds it is about, as in “you can delete all of them”; none when it covers every press.
  only: OwnerKind[]
  // KEEP: The kinds it stops before; none when it covers every press.
  until: OwnerKind[]
  quote: string
}

// KEEP: owner: they took the window over, and the agent waits without seeing it. rests: it has no window, but a yes to more than one press still stands.
type ComputerPhase = 'works' | 'asks' | 'waits' | 'owner' | 'stopped' | 'rests'

export interface ComputerUse {
  titanId: string
  task: string
  title: string
  app?: string
  icon?: string
  phase: ComputerPhase
  line?: string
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
