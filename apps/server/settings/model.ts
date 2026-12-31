import type { CommandAgent } from '#agents/provider.ts'
import type { MachinesSettings } from '#machines/model.ts'
import type { VoiceSettings } from '#voice/model.ts'
import type { LogMode } from '#diagnostics/log-line.ts'
import type { ViewPreferences } from '#preferences/model.ts'
import type { UpgradeChannel } from '#upgrade/model.ts'
import type { AgentConfig } from '#workers/model.ts'
import type { SeenChanges } from '#changelog/seen.ts'

export const SHARED_VIEW_KEYS = [
  'theme',
  'fontSize',
  'chatFontSize',
  'codeFontSize',
  'focusMode',
  'toolDetails',
  'thinkingDetails',
  'defaultTitanWidth',
] as const

export type SharedViewKey = (typeof SHARED_VIEW_KEYS)[number]

export const isSharedViewKey = ({ key }: { key: string }) =>
  SHARED_VIEW_KEYS.includes(key as SharedViewKey)

export type SharedView = Pick<ViewPreferences, SharedViewKey>

// off keeps Done cards on the Titan; a number of hours hides them after that long in Done, 0 right away.
export type DoneAfterHours = number | 'off'
export interface HelperModels {
  effort: string
  models: Omit<AgentConfig, 'quota'>[]
}

export type HelperSetting = 'auto' | 'off' | AgentConfig | HelperModels

export const SEND_WAYS = [
  'now',
  'queue',
] as const

export type SendWay = (typeof SEND_WAYS)[number]

export type AgentDefaults = Pick<AgentConfig, 'model' | 'effort' | 'mode'>
export type TitanDefaults = Partial<Record<AgentConfig['harness'], AgentDefaults>> & {
  accounts?: Record<string, AgentDefaults>
}

// The lighter model auto picks on each harness, and the one a chosen harness starts from.
export const HELPER_MODELS = {
  claude: 'sonnet',
  codex: 'gpt-6-luna',
  pi: 'default',
  agent: 'default',
} as const

export interface Settings extends SharedView {
  workersMemoryTokens: number
  agents: Record<string, CommandAgent>
  quotaWarningPercent: number
  voice: VoiceSettings
  machines: MachinesSettings
  // The apps and sites agents that control windows leave alone.
  neverOpen: string[]
  doneAfterHours: DoneAfterHours
  reviewMinutes: number
  helper: HelperSetting
  helperTurnMinutes: number
  titanDefaults: TitanDefaults
  // The Oracle opens with the filters it last had instead of only the current Titan's.
  oracleRememberFilters: boolean
  enterWhileWorking: SendWay
  // The Titan list's order as Titan ids; the Titan list decides where ids it does not name go.
  titanOrder: string[]
  hiddenTitans: string[]
  logs: LogMode
  logDays: number
  logMaxMB: number
  allowedHosts: string[]
  runnerPort: number
  agentsInRunner: boolean
  androidRefreshOnUpgrade: boolean
  desktopRefreshOnUpgrade: boolean
  desktopUpdates: boolean
  desktopUpdateChannel: UpgradeChannel
  desktopStopOnQuit: boolean
  upgradeChannel: UpgradeChannel
  whatsNewSeen: SeenChanges
}

export type PageSettings = Settings & {
  titans: Record<string, Pick<Settings, 'helper' | 'helperTurnMinutes' | 'reviewMinutes'> & {
    folders: string[]
    accounts?: string[]
    computer: boolean
  }>
  projects: Record<string, {
    folder?: string
    install?: string
  }>
}

export const SETTING_KEYS = [
  'quotaWarningPercent',
  'workersMemoryTokens',
  ...SHARED_VIEW_KEYS,
  'agents',
  'voice',
  'machines',
  'neverOpen',
  'doneAfterHours',
  'reviewMinutes',
  'helper',
  'helperTurnMinutes',
  'titanDefaults',
  'oracleRememberFilters',
  'enterWhileWorking',
  'titanOrder',
  'hiddenTitans',
  'logs',
  'logDays',
  'logMaxMB',
  'allowedHosts',
  'runnerPort',
  'agentsInRunner',
  'androidRefreshOnUpgrade',
  'desktopRefreshOnUpgrade',
  'desktopUpdates',
  'desktopUpdateChannel',
  'desktopStopOnQuit',
  'upgradeChannel',
  'whatsNewSeen',
] as const

export type SettingKey = (typeof SETTING_KEYS)[number]

export const TITAN_SETTING_KEYS = [
  'helper',
  'helperTurnMinutes',
  'reviewMinutes',
] as const satisfies SettingKey[]

export const isTitanSettingKey = ({ key }: { key: string }) =>
  (TITAN_SETTING_KEYS as readonly string[]).includes(key)

export const isSettingKey = ({ key }: { key: string }) =>
  SETTING_KEYS.includes(key as SettingKey)
