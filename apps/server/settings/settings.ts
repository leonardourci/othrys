import { WORKERS_MEMORY_TOKENS } from '#memory/names.ts'
import { DEFAULT_NEVER_OPEN } from '#computer/model.ts'
import { DEFAULT_MACHINES } from '#machines/model.ts'
import { DEFAULT_VOICE } from '#voice/model.ts'
import { DEFAULT_VIEW } from '#preferences/view.ts'
import { DEFAULT_DONE_HOURS } from '#tasks/retention-rules.ts'
import { NOTHING_SEEN } from '#changelog/seen.ts'
import { SHARED_VIEW_KEYS, type Settings, type SharedView } from './model.ts'

export const DEFAULT_REVIEW_MINUTES = 10
export const MILLISECONDS_PER_MINUTE = 60_000
export const MAX_TIMER_MINUTES = Math.floor(2_147_483_647 / MILLISECONDS_PER_MINUTE)
export const DEFAULT_LOG_DAYS = 7
export const MAX_LOG_DAYS = 365
export const DEFAULT_LOG_MAX_MB = 500
export const MAX_LOG_MB = 100_000
export const MAX_QUOTA_WARNING_PERCENT = 30
export const HOST_HEADER = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*(:\d{1,5})?$/

export const DEFAULT_SETTINGS: Settings = {
  quotaWarningPercent: 10,
  workersMemoryTokens: WORKERS_MEMORY_TOKENS,
  ...pickView({ view: DEFAULT_VIEW }),
  voice: DEFAULT_VOICE,
  machines: DEFAULT_MACHINES,
  neverOpen: DEFAULT_NEVER_OPEN,
  agentProfiles: {},
  agents: {},
  doneAfterHours: DEFAULT_DONE_HOURS,
  reviewMinutes: DEFAULT_REVIEW_MINUTES,
  helper: 'auto',
  helperTurnMinutes: 10,
  titanDefaults: {},
  oracleRememberFilters: false,
  enterWhileWorking: 'now',
  titanOrder: [],
  hiddenTitans: [],
  logs: 'on',
  logDays: DEFAULT_LOG_DAYS,
  logMaxMB: DEFAULT_LOG_MAX_MB,
  allowedHosts: [],
  runnerPort: 0,
  agentsInRunner: true,
  androidRefreshOnUpgrade: false,
  desktopRefreshOnUpgrade: false,
  desktopUpdates: false,
  desktopUpdateChannel: 'stable',
  desktopStopOnQuit: false,
  upgradeChannel: 'stable',
  whatsNewSeen: NOTHING_SEEN,
}

// Settings stored before a key existed lack it, so each missing key reads as its default.
export const withDefaults = ({ stored }: { stored: Partial<Settings> }): Settings => ({
  ...structuredClone(DEFAULT_SETTINGS),
  ...structuredClone(Object.fromEntries(Object.entries(stored).filter(([key]) => Object.hasOwn(
    DEFAULT_SETTINGS,
    key,
  )))),
})

export function pickView({ view }: { view: SharedView }): SharedView {
  return structuredClone(Object.fromEntries(SHARED_VIEW_KEYS.map(key => [
    key,
    view[key],
  ])) as unknown as SharedView)
}
