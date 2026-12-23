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
    widgetDescription: 'Hide, show and remove the Titans on this install, and see which repositories more than one Titan claims.',
    keywords: 'hide show remove delete repository repositories ownership list switcher',
  },
  voice: {
    title: 'Voice input',
    section: 'voice',
    icon: 'mic',
    widget: 'voice',
    keywords: 'microphone speech audio transcription Cohere download language',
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
    title: 'Titan chat width',
    section: 'layout',
    icon: 'chat-width',
    widget: 'titan-width',
    keywords: 'wide narrow size panel',
  },
  resetWidths: {
    title: 'Reset widths',
    section: 'layout',
    icon: 'reset',
    widget: 'reset-widths',
    widgetDescription: 'Restore the default chat width in every Titan.',
    keywords: 'restore default size',
  },
  lastMessageOnCards: {
    title: 'Agent updates on cards',
    section: 'cards',
    icon: 'cards',
    widget: 'card-updates',
    keywords: 'preview status progress',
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
    section: 'titans',
    icon: 'done',
    widget: 'done-cards',
    examples: ['Off'],
    keywords: 'archive clean finished completed retention',
  },
  reviewMinutes: {
    title: 'Recheck interval',
    section: 'rechecks',
    icon: 'reminder',
    widget: 'review-minutes',
    keywords: 'timer interval minutes often check',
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
    keywords: 'cheaper quota sonnet luna wakes',
  },
  titanAgent: {
    title: 'Starting account',
    section: 'titans',
    icon: 'agent',
    widget: 'starting-account',
    widgetDescription: 'The provider and named account a new Titan starts on.',
    keywords: 'defaults login provider orchestrator opus sonnet codex claude fast',
  },
  titanDefaults: {
    title: 'Model and effort',
    section: 'titans',
    icon: 'model',
    widget: 'titan-defaults',
    keywords: 'defaults orchestrator opus sonnet codex claude',
  },
  accounts: {
    title: 'Accounts',
    section: 'accounts',
    icon: 'you',
    widget: 'accounts',
    keywords: 'login provider home folder register claude codex',
  },
  quotaWarningPercent: {
    title: 'Quota warning',
    section: 'accounts',
    icon: 'warning',
    keywords: 'account quota usage limit threshold percent warning',
  },
  dispatch: {
    title: 'Titan dispatch',
    section: 'titans',
    icon: 'dispatch',
    widget: 'dispatch',
    keywords: 'rules workers agents models effort candidates accounts logins quota routing',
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
    label: 'Titans',
    icon: 'titan',
    note: 'Which Titans show, what a new Titan starts with and which agent and login each worker gets. Titan can update the dispatch rules and records each change in chat.',
  },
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
    note: 'Set the chat width beside the project rows.',
  },
  {
    id: 'cards',
    label: 'Cards and chat',
    icon: 'cards',
  },
  {
    id: 'accounts',
    label: 'Accounts',
    icon: 'you',
    note: ACCOUNTS_DESCRIPTION,
  },
  {
    id: 'routine',
    label: 'Routine helper',
    icon: 'helper',
  },
  {
    id: 'rechecks',
    label: 'Rechecks',
    icon: 'reminder',
  },
  {
    id: 'access',
    label: 'Access',
    icon: 'world',
    note: 'Othrys listens only on this computer. A name listed here, such as the one tailscale serve answers on, opens it from your other devices without a password.',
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
