import type { EventBase } from '#store/events.ts'
import type { Suggestion } from '#titan/transcripts-catalog.ts'

export const UPGRADE_COMMAND = '/upgrade'
export const RESTART_COMMAND = '/restart'

export const RESTART_SUGGESTION: Suggestion = {
  command: RESTART_COMMAND,
  description: 'Restart Othrys on its current code. Turns it cuts resume from their saved sessions.',
  source: 'Built-in',
  kind: 'command',
}

export const restartCommand = ({ text }: { text: string }) => text.trim() === RESTART_COMMAND

export const CHANGELOG_COMMAND = '/changelog'

export const CHANGELOG_SUGGESTION: Suggestion = {
  command: CHANGELOG_COMMAND,
  description: 'Show the latest Othrys release notes in the chat.',
  source: 'Built-in',
  kind: 'command',
}

export const changelogCommand = ({ text }: { text: string }) => text.trim() === CHANGELOG_COMMAND

const SERVER_COMMANDS: string[] = [
  UPGRADE_COMMAND,
  RESTART_COMMAND,
  CHANGELOG_COMMAND,
]

export const isServerCommand = ({ item }: { item?: Suggestion }): boolean =>
  item?.kind === 'command' && SERVER_COMMANDS.includes(item.command)

export const serverCommandText = ({ text }: { text: string }) =>
  SERVER_COMMANDS.includes(text.trim())

export const UPGRADE_SUGGESTION: Suggestion = {
  command: UPGRADE_COMMAND,
  description: 'Upgrade Othrys and restart its server. Workers keep going; any the restart pauses pick up again on their own.',
  source: 'Built-in',
  kind: 'command',
}

export const upgradeCommand = ({ text }: { text: string }) => text.trim() === UPGRADE_COMMAND

export const UPGRADE_CHANNELS = [
  'canary',
  'stable',
] as const

export type UpgradeChannel = (typeof UPGRADE_CHANNELS)[number]

export type UpgradeStepName = 'pull' | 'install' | 'build' | 'restart'

type StepWords = [todo: string, doing: string, done: string]

const STEP_WORDS: Record<UpgradeStepName, StepWords> = {
  pull: [
    'Pull',
    'Pulling',
    'Pulled',
  ],
  install: [
    'Install',
    'Installing',
    'Installed',
  ],
  build: [
    'Build',
    'Building',
    'Built',
  ],
  restart: [
    'Restart',
    'Restarting',
    'Restarted',
  ],
}

export const stepWords = ({ step }: { step: string }): StepWords => Object.hasOwn(
  STEP_WORDS,
  step,
) ? STEP_WORDS[step as UpgradeStepName] : [
    step,
    step,
    step,
  ]

export interface UpgradeStep {
  step: UpgradeStepName
  state: 'running' | 'done' | 'failed' | 'stopped'
  seconds: number
}

// One /upgrade the owner sent to Titan, from its place in the queue to the restarted server.
export interface UpgradeOperation {
  // The Titan message that asked for it.
  id: string
  // waiting: built, and restarting once no agent is mid-turn, on Restart now, or at restartBy.
  state: 'queued' | 'running' | 'waiting' | 'restarting' | 'done' | 'current' | 'failed' | 'refused' | 'stopped'
  // The Othrys folder, with the home folder shortened to ~.
  folder: string
  queuedAt: string
  startedAt?: string
  endedAt?: string
  steps: UpgradeStep[]
  from?: string
  to?: string
  version?: string
  // The step that failed or was stopped, and the last lines of its output.
  failed?: UpgradeStepName
  error?: string
  // Whether a failed or stopped upgrade put the folder back on from; false leaves it partly upgraded.
  rolledBack?: boolean
  // Why a refused upgrade did not start.
  reasons?: string[]
  // When a built upgrade restarts even if an agent is still mid-turn.
  restartBy?: string
}

export const restartNowCommand = ({ id }: { id: string }) => ({
  name: 'titan',
  args: [
    'upgrade',
    '--event-id',
    id,
    '--now',
  ],
})

export type UpgradeEvent = EventBase & {
  type: 'othrys.upgrade'
  data: UpgradeOperation
}

export interface UpgradeStatus {
  available: boolean
  checkedAt: string
}

const COMMIT_LENGTH = 7

// The chat's milestone line for an upgrade, by how far it got, and the icon each draws.
const MILESTONES = {
  started: {
    text: 'Upgrade started',
    icon: 'upgrade',
  },
  done: {
    text: 'Upgraded',
    icon: 'check',
  },
  current: {
    text: 'Already up to date',
    icon: 'check',
  },
  failed: {
    text: 'Upgrade failed',
    icon: 'error',
  },
  refused: {
    text: 'Upgrade not started',
    icon: 'error',
  },
  stopped: {
    text: 'Upgrade stopped',
    icon: 'stop',
  },
} as const

// One line per upgrade, reworded as it goes; a queued upgrade and a /restart have none.
export function upgradeMilestone({ operation }: { operation: UpgradeOperation }): {
  text: string
  commit?: string
} | undefined {
  if (operation.state === 'queued' || operation.steps[0]?.step === 'restart') {
    return undefined
  }

  if (operation.state === 'done' && operation.to) {
    const commit = operation.to.slice(
      0,
      COMMIT_LENGTH,
    )

    const version = operation.version
    const text = `${MILESTONES.done.text} to ${version ?? commit}`

    return version === undefined ? { text } : {
      text,
      commit,
    }
  }

  return {
    text: operation.state === 'running' || operation.state === 'waiting' || operation.state === 'restarting'
      ? MILESTONES.started.text
      : MILESTONES[operation.state].text,
  }
}

export const upgradeMilestoneIcon = ({ text }: { text: string }) => Object.values(MILESTONES)
  .find(milestone => text === milestone.text || text.startsWith(`${milestone.text} to `))?.icon
