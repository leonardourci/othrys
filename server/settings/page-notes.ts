import type { SettingSchema } from './schema.ts'

// How the Settings page lists a setting: its section, place in it, icon, custom widget and the extra words search finds it by.
export interface PageNote {
  section: string
  order: number
  icon: string
  widget?: string
  keywords: string[]
}

const TEXT_SIZE = [
  'font',
  'bigger',
  'smaller',
  'zoom',
  'scale',
  'readable',
]

const CARD_TOGGLES = ['expand']

interface PageText {
  title: string
  section: string
  icon: string
  keywords: string[]
  examples?: string[]
  widget?: string
  // A setting with no text in settings.json: the page draws it from this description.
  description?: string
}

// The Settings page's words and place for each setting; the order of the lines is the order on the page.
const PAGE_TEXT: Record<string, PageText> = {
  voice: {
    title: 'Voice input',
    section: 'voice',
    icon: 'mic',
    widget: 'voice',
    keywords: [
      'microphone',
      'speech',
      'audio',
      'transcription',
      'Cohere',
      'download',
      'language',
    ],
  },
  theme: {
    title: 'Theme',
    section: 'appearance',
    icon: 'theme',
    widget: 'theme',
    keywords: [
      'color',
      'night',
      'mode',
      'appearance',
    ],
  },
  fontSize: {
    title: 'Interface text size',
    section: 'appearance',
    icon: 'text-size',
    widget: 'text-size',
    keywords: TEXT_SIZE,
  },
  chatFontSize: {
    title: 'Chat text size',
    section: 'appearance',
    icon: 'comment',
    widget: 'chat-text-size',
    keywords: TEXT_SIZE,
  },
  codeFontSize: {
    title: 'Code text size',
    section: 'appearance',
    icon: 'tool',
    widget: 'code-text-size',
    keywords: [
      ...TEXT_SIZE,
      'monospace',
    ],
  },
  defaultTitanWidth: {
    title: 'Titan chat width',
    section: 'layout',
    icon: 'chat-width',
    widget: 'titan-width',
    keywords: [
      'wide',
      'narrow',
      'size',
      'panel',
    ],
  },
  resetWidths: {
    title: 'Reset widths',
    section: 'layout',
    icon: 'reset',
    widget: 'reset-widths',
    description: 'Restore saved widths in every Titan.',
    keywords: [
      'restore',
      'default',
      'size',
    ],
  },
  lastMessageOnCards: {
    title: 'Agent updates on cards',
    section: 'cards',
    icon: 'cards',
    widget: 'card-updates',
    keywords: [
      'preview',
      'status',
      'progress',
    ],
  },
  focusMode: {
    title: 'Focus mode',
    section: 'cards',
    icon: 'focus',
    widget: 'focus-mode',
    keywords: [
      'quiet',
      'clean',
      'distraction',
    ],
  },
  toolDetails: {
    title: 'Tool call details',
    section: 'cards',
    icon: 'tool',
    widget: 'tool-details',
    keywords: [
      'commands',
      'calls',
      ...CARD_TOGGLES,
    ],
  },
  thinkingDetails: {
    title: 'Thinking details',
    section: 'cards',
    icon: 'thinking',
    widget: 'thinking-details',
    keywords: [
      'reasoning',
      ...CARD_TOGGLES,
    ],
  },
  doneAfterHours: {
    title: 'Hide Done cards',
    section: 'titan',
    icon: 'done',
    widget: 'done-cards',
    examples: ['Off'],
    keywords: [
      'archive',
      'clean',
      'finished',
      'completed',
      'retention',
    ],
  },
  reviewMinutes: {
    title: 'Recheck interval',
    section: 'reviews',
    icon: 'reminder',
    widget: 'review-minutes',
    keywords: [
      'timer',
      'interval',
      'minutes',
      'often',
      'check',
    ],
  },
  helper: {
    title: 'Routine helper',
    section: 'routine',
    icon: 'helper',
    widget: 'helper',
    examples: [
      'Automatic',
      'Off',
      'Choose',
    ],
    keywords: [
      'cheaper',
      'quota',
      'sonnet',
      'luna',
      'wakes',
    ],
  },
  titanAgent: {
    title: 'Starting account',
    section: 'agent',
    icon: 'agent',
    widget: 'starting-account',
    description: 'The provider and named account a new Titan starts on.',
    keywords: [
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
  titanDefaults: {
    title: 'Model and effort',
    section: 'agent',
    icon: 'model',
    widget: 'titan-defaults',
    keywords: [
      'defaults',
      'orchestrator',
      'opus',
      'sonnet',
      'codex',
      'claude',
    ],
  },
  accounts: {
    title: 'Accounts',
    section: 'accounts',
    icon: 'you',
    widget: 'accounts',
    keywords: [
      'login',
      'provider',
      'home',
      'folder',
      'register',
      'claude',
      'codex',
    ],
  },
  dispatch: {
    title: 'Titan dispatch',
    section: 'dispatch',
    icon: 'dispatch',
    widget: 'dispatch',
    keywords: [
      'rules',
      'workers',
      'agents',
      'models',
      'effort',
      'candidates',
      'accounts',
      'logins',
      'quota',
      'routing',
    ],
  },
  logs: {
    title: 'Logging',
    section: 'logs',
    icon: 'logs',
    widget: 'log-level',
    keywords: [
      'debug',
      'diagnostics',
      'performance',
      'metrics',
      'memory',
      'timing',
      'trace',
    ],
  },
  logDays: {
    title: 'Keep logs for',
    section: 'logs',
    icon: 'log-days',
    widget: 'log-days',
    keywords: [
      'retention',
      'days',
      'clean',
      'delete',
      'storage',
    ],
  },
  logMaxMB: {
    title: 'Log size limit',
    section: 'logs',
    icon: 'log-size',
    widget: 'log-size',
    keywords: [
      'disk',
      'space',
      'size',
      'megabytes',
      'storage',
    ],
  },
  allowedHosts: {
    title: 'Allowed host names',
    section: 'access',
    icon: 'world',
    widget: 'allowed-hosts',
    keywords: [
      'tailscale',
      'phone',
      'remote',
      'network',
      'origin',
      'domain',
      'https',
    ],
  },
  version: {
    title: 'Version and upgrade',
    section: 'about',
    icon: 'about',
    widget: 'about',
    description: 'The running build and whether a newer Othrys is available.',
    keywords: [
      'update',
      'release',
      'build',
      'license',
      'credits',
    ],
  },
  desktopRefreshOnUpgrade: {
    title: 'Refresh Mac app after source upgrades',
    section: 'about',
    icon: 'settings',
    keywords: [
      'mac',
      'desktop',
      'update',
    ],
  },
  desktopUpdates: {
    title: 'Automatic Mac app updates',
    section: 'about',
    icon: 'settings',
    keywords: [
      'mac',
      'desktop',
      'update',
    ],
  },
  desktopUpdateChannel: {
    title: 'Mac app update channel',
    section: 'about',
    icon: 'settings',
    keywords: [
      'mac',
      'desktop',
      'update',
    ],
  },
  desktopStopOnQuit: {
    title: 'Stop Othrys when quitting the app',
    section: 'about',
    icon: 'about',
    keywords: [
      'mac',
      'desktop',
      'quit',
      'service',
    ],
  },
  upgradeChannel: {
    title: 'Upgrade channel',
    section: 'about',
    icon: 'upgrade',
    keywords: ['update'],
  },
}

const PAGE_IDS = Object.keys(PAGE_TEXT)

export const noted = <T extends Record<string, SettingSchema>>({ schema }: { schema: T }): T => Object.fromEntries(Object.entries(schema).map(([
  id,
  setting,
]) => {
  const text = PAGE_TEXT[id]

  if (!text) {
    return [
      id,
      setting,
    ]
  }

  const {
    title,
    examples,
    section,
    icon,
    widget,
    keywords,
  } = text

  return [
    id,
    {
      ...setting,
      title,
      ...examples ? { examples } : {},
      'x-page': {
        section,
        order: PAGE_IDS.indexOf(id),
        icon,
        ...widget ? { widget } : {},
        keywords,
      },
    },
  ]
})) as T

// What the page shows that no setting in settings.json holds: its own controls, with their text.
export const PAGE_WIDGETS: Record<string, SettingSchema> = noted({
  schema: Object.fromEntries(Object.entries(PAGE_TEXT)
    .filter(([
      , text,
    ]) => text.description)
    .map(([
      id,
      text,
    ]) => [
      id,
      {
        type: 'object',
        description: text.description,
      },
    ])),
})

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
