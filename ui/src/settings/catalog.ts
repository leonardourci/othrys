import { tokens } from '#oracle/query.ts'
import { GLOBAL_SCHEMA, TITAN_SCHEMA } from '#settings/schema.ts'

export const SETTING_ICONS: Record<string, string> = {
  voice: 'mic',
  theme: 'theme',
  fontSize: 'text-size',
  chatFontSize: 'comment',
  codeFontSize: 'tool',
  defaultTitanWidth: 'chat-width',
  resetWidths: 'reset',
  lastMessageOnCards: 'cards',
  focusMode: 'focus',
  toolDetails: 'tool',
  thinkingDetails: 'thinking',
  headsDispatch: 'dispatch',
  version: 'about',
  doneAfterHours: 'done',
  reviewMinutes: 'reminder',
  helper: 'helper',
  titanAgent: 'agent',
  titanDefaults: 'model',
  accounts: 'you',
  logs: 'logs',
  logDays: 'log-days',
  logMaxMB: 'log-size',
  allowedHosts: 'world',
  desktopStopOnQuit: 'about',
  upgradeChannel: 'upgrade',
}

// Every setting the Settings page shows, with the words a search finds it by; the Oracle will move to this list.
export const SETTINGS_SECTIONS = [
  {
    id: 'voice',
    label: 'Voice',
    icon: 'mic',
    note: 'Speak into any composer. Transcription runs on your chosen server.',
  },
  {
    id: 'appearance',
    label: 'Appearance',
    icon: 'theme',
  },
  {
    id: 'layout',
    label: 'Layout',
    icon: 'columns',
    note: 'Save widths and resize this Titan.',
  },
  {
    id: 'cards',
    label: 'Cards and chat',
    icon: 'cards',
  },
  {
    id: 'titan',
    label: 'Titan',
    icon: 'titan',
  },
  {
    id: 'accounts',
    label: 'Accounts',
    icon: 'you',
    note: 'Claude Code and Codex logins from homes you already use. Titan can also add one for you.',
  },
  {
    id: 'routine',
    label: 'Routine helper',
    icon: 'helper',
  },
  {
    id: 'reviews',
    label: 'Rechecks',
    icon: 'reminder',
  },
  {
    id: 'agent',
    label: 'Titan defaults',
    icon: 'model',
    note: 'What a new Titan starts with. Existing Titans and worker dispatch keep their choices.',
  },
  {
    id: 'dispatch',
    label: 'Titan dispatch',
    icon: 'dispatch',
    note: 'Which agent and which login each worker gets. Titan can update these settings and records each change in chat.',
  },
  {
    id: 'logs',
    label: 'Logs',
    icon: 'logs',
    note: 'Timestamped lines on this machine for debugging Othrys: what each action did, how long it took and how much memory the server used. Read them from the home’s logs folder.',
  },
  {
    id: 'access',
    label: 'Access',
    icon: 'world',
    note: 'Othrys listens only on this computer. A name listed here, such as the one tailscale serve answers on, opens it from your other devices without a password.',
  },
  {
    id: 'about',
    label: 'About',
    icon: 'about',
  },
] as const satisfies readonly {
  id: string
  label: string
  icon: string
  // A line under the heading that frames the whole section.
  note?: string
}[]

type SettingsSection = (typeof SETTINGS_SECTIONS)[number]['id']

export interface CatalogEntry {
  id: string
  section: SettingsSection
  label: string
  description: string
  // The values a control offers, so searching for "dark" finds Theme.
  values?: string[]
  // Words that only widen a search word matching nothing directly, so "bigger" finds the text sizes.
  related: string[]
}

const TEXT_SIZE = [
  'font',
  'bigger',
  'smaller',
  'zoom',
  'scale',
  'readable',
]

export const UPGRADE_CHANNEL_OPTIONS = [
  {
    value: 'stable',
    label: 'Stable',
  },
  {
    value: 'canary',
    label: 'Canary',
  },
]

export const SETTINGS_CATALOG: CatalogEntry[] = [
  {
    id: 'voice',
    section: 'voice',
    label: 'Voice input',
    description: GLOBAL_SCHEMA.voice.description,
    related: [
      'microphone',
      'speech',
      'audio',
      'transcription',
      'Cohere',
      'download',
      'language',
    ],
  },
  {
    id: 'theme',
    section: 'appearance',
    label: 'Theme',
    description: GLOBAL_SCHEMA.theme.description,
    values: [
      'System',
      'Light',
      'Dark',
    ],
    related: [
      'color',
      'night',
      'mode',
      'appearance',
    ],
  },
  {
    id: 'fontSize',
    section: 'appearance',
    label: 'Interface text size',
    description: GLOBAL_SCHEMA.fontSize.description,
    related: TEXT_SIZE,
  },
  {
    id: 'chatFontSize',
    section: 'appearance',
    label: 'Chat text size',
    description: GLOBAL_SCHEMA.chatFontSize.description,
    related: TEXT_SIZE,
  },
  {
    id: 'codeFontSize',
    section: 'appearance',
    label: 'Code text size',
    description: GLOBAL_SCHEMA.codeFontSize.description,
    related: [
      ...TEXT_SIZE,
      'monospace',
    ],
  },
  {
    id: 'defaultTitanWidth',
    section: 'layout',
    label: 'Titan chat width',
    description: 'Resize this Titan’s chat and save the width for new Titans.',
    related: [
      'wide',
      'narrow',
      'size',
      'panel',
    ],
  },
  {
    id: 'resetWidths',
    section: 'layout',
    label: 'Reset widths',
    description: 'Restore saved widths in every Titan.',
    related: [
      'restore',
      'default',
      'size',
    ],
  },
  {
    id: 'lastMessageOnCards',
    section: 'cards',
    label: 'Agent updates on cards',
    description: GLOBAL_SCHEMA.lastMessageOnCards.description,
    related: [
      'preview',
      'status',
      'progress',
    ],
  },
  {
    id: 'focusMode',
    section: 'cards',
    label: 'Focus mode',
    description: GLOBAL_SCHEMA.focusMode.description,
    related: [
      'quiet',
      'clean',
      'distraction',
    ],
  },
  {
    id: 'toolDetails',
    section: 'cards',
    label: 'Tool call details',
    description: GLOBAL_SCHEMA.toolDetails.description,
    related: [
      'commands',
      'calls',
      'expand',
    ],
  },
  {
    id: 'thinkingDetails',
    section: 'cards',
    label: 'Thinking details',
    description: GLOBAL_SCHEMA.thinkingDetails.description,
    related: [
      'reasoning',
      'expand',
    ],
  },
  {
    id: 'doneAfterHours',
    section: 'titan',
    label: 'Hide Done cards',
    description: GLOBAL_SCHEMA.doneAfterHours.description,
    values: ['Off'],
    related: [
      'archive',
      'clean',
      'finished',
      'completed',
      'retention',
    ],
  },
  {
    id: 'reviewMinutes',
    section: 'reviews',
    label: 'Recheck interval',
    description: TITAN_SCHEMA.reviewMinutes.description,
    related: [
      'timer',
      'interval',
      'minutes',
      'often',
      'check',
    ],
  },
  {
    id: 'helper',
    section: 'routine',
    label: 'Routine helper',
    description: TITAN_SCHEMA.helper.description,
    values: [
      'Automatic',
      'Off',
      'Choose',
    ],
    related: [
      'cheaper',
      'quota',
      'sonnet',
      'luna',
      'wakes',
    ],
  },
  {
    id: 'titanAgent',
    section: 'agent',
    label: 'Starting account',
    description: 'The provider and named account a new Titan starts on.',
    related: [
      'defaults',
      'login',
      'provider',
      'orchestrator',
      'opus',
      'sonnet',
      'codex',
      'claude',
      'fast',
    ],
  },
  {
    id: 'titanDefaults',
    section: 'agent',
    label: 'Model, effort and permissions',
    description: GLOBAL_SCHEMA.titanDefaults.description,
    related: [
      'defaults',
      'orchestrator',
      'opus',
      'sonnet',
      'codex',
      'claude',
      'bypass',
      'mode',
    ],
  },
  {
    id: 'accounts',
    section: 'accounts',
    label: 'Accounts',
    description: 'Claude Code and Codex logins from homes you already use. Titan can also add one for you.',
    related: [
      'login',
      'provider',
      'home',
      'folder',
      'register',
      'claude',
      'codex',
    ],
  },
  {
    id: 'headsDispatch',
    section: 'dispatch',
    label: 'Titan dispatch',
    description: 'Which agent and which login each worker gets. Titan can update these settings and records each change in chat.',
    related: [
      'rules',
      'workers',
      'agents',
      'models',
      'effort',
      'permissions',
      'candidates',
      'accounts',
      'logins',
      'quota',
      'routing',
    ],
  },
  {
    id: 'logs',
    section: 'logs',
    label: 'Logging',
    description: GLOBAL_SCHEMA.logs.description,
    values: [
      'Off',
      'On',
      'Detailed',
    ],
    related: [
      'debug',
      'diagnostics',
      'performance',
      'metrics',
      'memory',
      'timing',
      'trace',
    ],
  },
  {
    id: 'logDays',
    section: 'logs',
    label: 'Keep logs for',
    description: GLOBAL_SCHEMA.logDays.description,
    related: [
      'retention',
      'days',
      'clean',
      'delete',
      'storage',
    ],
  },
  {
    id: 'logMaxMB',
    section: 'logs',
    label: 'Log size limit',
    description: GLOBAL_SCHEMA.logMaxMB.description,
    related: [
      'disk',
      'space',
      'size',
      'megabytes',
      'storage',
    ],
  },
  {
    id: 'allowedHosts',
    section: 'access',
    label: 'Allowed host names',
    description: GLOBAL_SCHEMA.allowedHosts.description,
    related: [
      'tailscale',
      'phone',
      'remote',
      'network',
      'origin',
      'domain',
      'https',
    ],
  },
  {
    id: 'version',
    section: 'about',
    label: 'Version and upgrade',
    description: 'The running build and whether a newer Othrys is available.',
    related: [
      'update',
      'release',
      'build',
      'license',
      'credits',
    ],
  },
  {
    id: 'desktopRefreshOnUpgrade',
    section: 'about',
    label: 'Refresh Mac app after source upgrades',
    description: GLOBAL_SCHEMA.desktopRefreshOnUpgrade.description,
    related: [
      'mac',
      'desktop',
      'update',
    ],
  },
  {
    id: 'desktopUpdates',
    section: 'about',
    label: 'Automatic Mac app updates',
    description: GLOBAL_SCHEMA.desktopUpdates.description,
    related: [
      'mac',
      'desktop',
      'update',
    ],
  },
  {
    id: 'desktopUpdateChannel',
    section: 'about',
    label: 'Mac app update channel',
    description: GLOBAL_SCHEMA.desktopUpdateChannel.description,
    related: [
      'mac',
      'desktop',
      'update',
    ],
  },
  {
    id: 'desktopStopOnQuit',
    section: 'about',
    label: 'Stop Othrys when quitting the app',
    description: GLOBAL_SCHEMA.desktopStopOnQuit.description,
    related: [
      'mac',
      'desktop',
      'quit',
      'service',
    ],
  },
  {
    id: 'upgradeChannel',
    section: 'about',
    label: 'Upgrade channel',
    description: GLOBAL_SCHEMA.upgradeChannel.description,
    values: UPGRADE_CHANNEL_OPTIONS.map(({ label }) => label),
    related: ['update'],
  },
]

export interface SettingsMatch {
  entry: CatalogEntry
  // The query words found directly, for highlighting.
  terms: string[]
}

const directText = ({ entry }: { entry: CatalogEntry }) => [
  entry.label,
  entry.description,
  ...entry.values ?? [],
].join(' ')
  .toLowerCase()

export function searchSettings({
  query,
  entries = SETTINGS_CATALOG,
}: {
  query: string
  entries?: CatalogEntry[]
}): SettingsMatch[] {
  const asked = tokens({ text: query })
  const direct = new Set(asked
    .filter(word => entries.some(entry => directText({ entry }).includes(word))))

  return entries.flatMap(entry => {
    const text = directText({ entry })
    const found = asked.every(word => direct.has(word)
      ? text.includes(word)
      : entry.related.some(related => related.startsWith(word)))

    return found ? [
      {
        entry,
        terms: asked.filter(word => direct.has(word)),
      },
    ] : []
  })
}
