import type { SettingSchema } from './schema.ts'

export interface PageNote {
  section: (typeof SETTINGS_SECTIONS)[number]['id']
  order: number
  icon: string
  widget?: string
  keywords: string[]
}

const TEXT_SIZE = 'font bigger smaller zoom scale readable'

const DESKTOP_UPDATE_KEYWORDS = 'mac desktop update'

interface PageText extends Omit<PageNote, 'order' | 'keywords'> {
  keywords: string
  title: string
  examples?: string[]
  widgetDescription?: string
}

const PAGE_TEXT: Record<string, PageText> = {
  titanList: {
    title: 'Titans',
    section: 'titans',
    icon: 'titan',
    widget: 'titan-list',
    widgetDescription: 'Each Titan with its projects, folders, accounts and memories. Open a project for its install command and its reviews with deslop, and a Titan for its recheck interval, chat width and reviews, or to hide or remove it, and see which repositories more than one Titan claims.',
    keywords: 'titan titans hide show remove delete repository repositories ownership list switcher width memory memories inscribe icon color folder folders deslop review reviews code quality check version update',
  },
  voice: {
    title: 'Voice input',
    section: 'voice',
    icon: 'mic',
    widget: 'voice',
    keywords: 'microphone speech audio transcription Cohere download language',
  },
  computerUse: {
    title: 'Computer use',
    section: 'computer',
    icon: 'press',
    widget: 'computer-use',
    widgetDescription: 'Tasks of these Titans control windows on this Mac, behind the ones you work in. Fixed rules make them ask before they pay, send, delete, create an account or accept terms. That stops mistakes, not every trick. Othrys keeps no pictures; those an agent looks at stay in its session history.',
    keywords: 'computer control mouse keyboard windows apps screen cua driver accessibility recording install set up agents click type',
  },
  neverOpen: {
    title: 'Never open',
    section: 'computer',
    icon: 'hand',
    widget: 'never-open',
    keywords: 'computer block apps sites password bank private close',
  },
  agentProfiles: {
    title: 'Browser profile',
    section: 'computer',
    icon: 'user',
    widget: 'agent-profiles',
    keywords: 'computer chrome edge brave profile account work personal agents',
  },
  theme: {
    title: 'Theme',
    section: 'appearance',
    icon: 'theme',
    widget: 'theme',
    keywords: 'color night mode appearance',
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
    keywords: `${TEXT_SIZE} monospace`,
  },
  defaultTitanWidth: {
    title: 'Default chat width',
    section: 'layout',
    icon: 'chat-width',
    widget: 'titan-width',
    keywords: 'wide narrow size panel resize titan',
  },
  resetWidths: {
    title: 'Reset widths',
    section: 'layout',
    icon: 'reset',
    widget: 'reset-widths',
    widgetDescription: 'Restore the default widths of the chat and the project rows in every Titan.',
    keywords: 'restore default size',
  },
  focusMode: {
    title: 'Focus mode',
    section: 'cards',
    icon: 'focus',
    widget: 'focus-mode',
    keywords: 'quiet clean distraction',
  },
  toolDetails: {
    title: 'Tool call details',
    section: 'cards',
    icon: 'tool',
    widget: 'tool-details',
    keywords: 'commands calls expand',
  },
  thinkingDetails: {
    title: 'Thinking details',
    section: 'cards',
    icon: 'thinking',
    widget: 'thinking-details',
    keywords: 'reasoning expand',
  },
  doneAfterHours: {
    title: 'Hide Done cards',
    section: 'cards',
    icon: 'done',
    widget: 'done-cards',
    examples: ['Off'],
    keywords: 'archive clean finished completed retention',
  },
  reviewMinutes: {
    title: 'Recheck interval',
    section: 'titans',
    icon: 'reminder',
    widget: 'review-minutes',
    keywords: 'timer interval minutes often check rechecks',
  },
  models: {
    title: 'Models',
    section: 'models',
    icon: 'model',
    widget: 'models',
    widgetDescription: 'Your accounts, the four dispatch levels and the routine helper.',
    keywords: 'accounts login logins provider home homes folder register claude codex pi dispatch rules candidates levels simple medium hard premium models effort workers agents routing routine helper cheaper quota luna choose settings wakes defaults orchestrator opus sonnet fast starting account',
  },
  quotaWarningPercent: {
    title: 'Quota warning',
    section: 'models',
    icon: 'warning',
    keywords: 'account quota usage limit threshold percent warning',
  },
  logs: {
    title: 'Logging',
    section: 'debugging',
    icon: 'logs',
    widget: 'log-level',
    keywords: 'debug diagnostics performance metrics memory timing trace',
  },
  logDays: {
    title: 'Keep logs for',
    section: 'debugging',
    icon: 'log-days',
    widget: 'log-days',
    keywords: 'retention days clean delete storage',
  },
  logMaxMB: {
    title: 'Log size limit',
    section: 'debugging',
    icon: 'log-size',
    widget: 'log-size',
    keywords: 'disk space size megabytes storage',
  },
  notifications: {
    title: 'Notifications on this device',
    section: 'access',
    icon: 'bell',
    widget: 'notifications',
    widgetDescription: 'What agents send you, also when Othrys is closed.',
    keywords: 'push notification notify reminder phone browser permission alert test device lock screen',
  },
  remoteAccess: {
    title: 'Remote access',
    section: 'access',
    icon: 'world',
    widget: 'remote-access',
    widgetDescription: 'The address that opens Othrys on your phone and other computers through Tailscale.',
    keywords: 'tailscale serve phone mobile remote address link url magicdns tailnet',
  },
  allowedHosts: {
    title: 'Allowed host names',
    section: 'access',
    icon: 'world',
    widget: 'allowed-hosts',
    keywords: 'tailscale phone remote network origin domain https',
  },
  version: {
    title: 'Version and upgrade',
    section: 'about',
    icon: 'about',
    widget: 'about',
    widgetDescription: 'The running build and whether a newer Othrys is available.',
    keywords: 'update release build license credits',
  },
  desktopRefreshOnUpgrade: {
    title: 'Refresh Mac app after source upgrades',
    section: 'about',
    icon: 'settings',
    keywords: DESKTOP_UPDATE_KEYWORDS,
  },
  desktopUpdates: {
    title: 'Automatic Mac app updates',
    section: 'about',
    icon: 'settings',
    keywords: DESKTOP_UPDATE_KEYWORDS,
  },
  desktopUpdateChannel: {
    title: 'Mac app update channel',
    section: 'about',
    icon: 'settings',
    keywords: DESKTOP_UPDATE_KEYWORDS,
  },
  desktopStopOnQuit: {
    title: 'Stop Othrys when quitting the app',
    section: 'about',
    icon: 'about',
    keywords: 'mac desktop quit service',
  },
  upgradeChannel: {
    title: 'Upgrade channel',
    section: 'about',
    icon: 'upgrade',
    keywords: 'update',
  },
  enterWhileWorking: {
    title: 'Enter while an agent works',
    section: 'cards',
    icon: 'send',
    keywords: 'keyboard shortcut return queue steer composer message',
  },
}

const PAGE_IDS = Object.keys(PAGE_TEXT)

export const noted = <T extends Record<string, SettingSchema>>({
  schema,
}: {
  schema: T
}): T => Object.fromEntries(Object.entries(schema).map(([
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

  const page: PageNote = {
    section,
    order: PAGE_IDS.indexOf(id),
    icon,
    widget,
    keywords: keywords.split(' '),
  }
  const described: SettingSchema = {
    ...setting,
    title,
  }

  if (examples) {
    described.examples = examples
  }

  described['x-page'] = page

  return [
    id,
    described,
  ]
})) as T

export const PAGE_WIDGETS: Record<string, SettingSchema> = noted({
  schema: Object.fromEntries(Object.entries(PAGE_TEXT)
    .filter(([
      , text,
    ]) => text.widgetDescription)
    .map(([
      id,
      text,
    ]) => [
      id,
      {
        type: 'object',
        description: text.widgetDescription,
      },
    ])),
})

export const ACCOUNTS_DESCRIPTION = 'Agent logins from homes you already use. Titan can also add one for you.'

export const SETTINGS_SECTIONS = [
  {
    id: 'titans',
    label: 'Titans and projects',
    icon: 'titan',
  },
  {
    id: 'models',
    label: 'Models',
    icon: 'model',
  },
  {
    id: 'voice',
    label: 'Voice',
    icon: 'mic',
    note: 'Speak into any composer. Transcription runs on your chosen server.',
  },
  {
    id: 'computer',
    label: 'Computer use',
    icon: 'press',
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
    note: 'Set the default chat width beside the project rows.',
  },
  {
    id: 'cards',
    label: 'Cards and chat',
    icon: 'cards',
  },
  {
    id: 'access',
    label: 'Access',
    icon: 'world',
    note: 'Othrys listens only on this computer. A name listed here, such as its Tailscale name, opens it from your other devices.',
  },
  {
    id: 'debugging',
    label: 'Debugging Othrys',
    icon: 'logs',
    note: 'Timestamped lines on this machine for debugging Othrys: what each action did, how long it took and how much memory the server used. Read them from the home’s logs folder.',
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
  note?: string
}[]
