import { BANKS, PASSWORDS } from '#computer/model.ts'
import { DEFAULT_MACHINES } from '#machines/model.ts'
import { DEFAULT_VOICE, VOICE_IDLE_OPTIONS } from '#voice/model.ts'
import { LOG_MODES } from '#diagnostics/log-line.ts'
import { DEFAULT_VIEW, VIEW_SIZE_LIMITS } from '#preferences/view.ts'
import { LANDINGS, MERGERS } from '#tasks/delivery/model.ts'
import { MAX_DONE_HOURS } from '#tasks/retention-rules.ts'
import { HOME_OR_ABSOLUTE, TITAN_ID } from '#titan/identity.ts'
import { TITAN_ICONS } from '#titan/titan-names.ts'
import { UPGRADE_CHANNELS } from '#upgrade/model.ts'
import { ACCOUNT_LABEL_MAX } from '#accounts/account-choice.ts'
import { LEVELS, NAME } from '#accounts/dispatch-check.ts'
import { AGENT_FLAG } from '#workers/model.ts'
import { PROJECT_MEMORY_TOKENS, START_MEMORY_TOKENS, WORKERS_MEMORY_TOKENS } from '#memory/names.ts'
import { HARNESSES } from '#agents/providers.ts'
import { SEND_WAYS, type Settings } from './model.ts'
import { ACCOUNTS_DESCRIPTION, noted, PAGE_WIDGETS, SETTINGS_SECTIONS, type PageNote } from './page-notes.ts'
import { DEFAULT_SETTINGS, HOST_HEADER, MAX_LOG_DAYS, MAX_LOG_MB, MAX_TIMER_MINUTES, MAX_QUOTA_WARNING_PERCENT } from './settings.ts'

export interface SettingSchema {
  type?: 'object' | 'array' | 'string' | 'integer' | 'number' | 'boolean'
  description?: string
  default?: unknown
  enum?: readonly string[]
  minimum?: number
  maximum?: number
  minLength?: number
  maxLength?: number
  pattern?: string
  items?: SettingSchema
  minItems?: number
  uniqueItems?: boolean
  properties?: Record<string, SettingSchema>
  additionalProperties?: SettingSchema | boolean
  propertyNames?: SettingSchema
  required?: readonly string[]
  oneOf?: SettingSchema[]
  dependentRequired?: Record<string, string[]>
  affects?: string[]
  requires?: string[]
  $schema?: string
  title?: string
  examples?: string[]
  'x-page'?: PageNote
}

interface SettingsRoot extends SettingSchema {
  properties: Record<string, SettingSchema>
  'x-sections': typeof SETTINGS_SECTIONS
  'x-widgets': Record<string, SettingSchema>
}

type DescribedSetting = SettingSchema & { description: string }

const SEEN_CHANGE = /^\d{4}-\d{2}-\d{2}-\d{8}$/

const bool = ({
  description,
  default: value,
  affects,
}: {
  description: string
  default: boolean
  affects?: string[]
}): DescribedSetting => ({
  type: 'boolean',
  description,
  default: value,
  ...affects ? { affects } : {},
})

const whole = ({
  description,
  minimum,
  maximum,
  default: value,
}: {
  description: string
  minimum: number
  maximum?: number
  default?: number
}): DescribedSetting => ({
  type: 'integer',
  description,
  minimum,
  ...maximum === undefined ? {} : { maximum },
  ...value === undefined ? {} : { default: value },
})

const choice = ({
  description,
  values,
  default: value,
}: {
  description: string
  values: readonly string[]
  default?: string
}): DescribedSetting => ({
  type: 'string',
  description,
  enum: values,
  ...value === undefined ? {} : { default: value },
})

const text = ({
  description,
  pattern,
}: {
  description: string
  pattern?: RegExp
}): DescribedSetting => ({
  type: 'string',
  description,
  minLength: 1,
  ...pattern ? { pattern: pattern.source } : {},
})

const fontSize = ({
  description,
  key,
}: {
  description: string
  key: 'fontSize' | 'chatFontSize' | 'codeFontSize'
}) => whole({
  description,
  minimum: VIEW_SIZE_LIMITS[key].min,
  maximum: VIEW_SIZE_LIMITS[key].max,
  default: DEFAULT_VIEW[key],
})

const titanIds = ({
  description,
  defaults = [],
}: {
  description: string
  defaults?: string[]
}): DescribedSetting => ({
  type: 'array',
  description,
  items: text({
    description: 'A Titan id',
    pattern: TITAN_ID,
  }),
  uniqueItems: true,
  default: defaults,
})

const agentDefaults = ({
  description,
}: {
  description: string
}): SettingSchema => ({
  type: 'object',
  description,
  additionalProperties: true,
  properties: {
    model: text({
      description: 'The model; leave it out for the next default in line',
      pattern: AGENT_FLAG,
    }),
    effort: text({
      description: 'The effort; leave it out for the next default in line',
      pattern: AGENT_FLAG,
    }),
  },
})

const CHANNEL_OPTIONS = UPGRADE_CHANNELS.toSorted((
  left,
  right,
) => Number(right === 'stable') - Number(left === 'stable'))

const RAW_GLOBAL_SCHEMA = {
  workersMemoryTokens: whole({
    description: 'The most estimated tokens the shared memory/workers.md may hold. Every Titan checks this limit during inscribe; one pending question to the owner covers them all.',
    minimum: 1,
    default: WORKERS_MEMORY_TOKENS,
  }),
  voice: {
    type: 'object',
    description: 'The transcription server, model, spoken language and idle model unload.',
    default: DEFAULT_VOICE,
    additionalProperties: false,
    required: [
      'serverUrl',
      'model',
      'language',
      'idleUnload',
    ],
    properties: {
      serverUrl: {
        type: 'string',
        pattern: '^(https?://[^\\s]+)?$',
        description: 'A custom transcription server base URL configured in settings.json, or empty for the bundled server.',
      },
      model: {
        type: 'string',
        minLength: 1,
        maxLength: 256,
      },
      language: {
        description: 'Spoken language override, configured in settings.json. auto detects the language of each recording.',
        type: 'string',
        pattern: '^(auto|[a-z]{2,3}(-[A-Za-z0-9]+)?)$',
      },
      idleUnload: {
        type: 'string',
        enum: VOICE_IDLE_OPTIONS,
      },
    },
  },
  machines: {
    type: 'object',
    description: 'The machines the Usage window shows, each read from the othrys-vitals that runs on it.',
    default: DEFAULT_MACHINES,
    additionalProperties: true,
    required: [
      'here',
      'others',
    ],
    properties: {
      here: {
        type: 'string',
        pattern: '^(https?://[^\\s/]+)?$',
        description: 'Where othrys-vitals answers on this machine, or empty for its own http://127.0.0.1:4748. With an address of your own, Othrys never installs or updates it.',
      },
      others: {
        type: 'array',
        description: 'Where othrys-vitals answers on your other machines, such as https://homelab.tail1234.ts.net:4748. Take an address out to remove that machine.',
        items: {
          type: 'string',
          pattern: '^https?://[^\\s/]+$',
        },
        uniqueItems: true,
      },
    },
  },
  neverOpen: {
    type: 'array',
    description: 'Apps and sites that agents leave alone when they control windows on this computer. Write an app by its name and a site by its address.',
    default: DEFAULT_SETTINGS.neverOpen,
    items: text({ description: `An app, a site, ${PASSWORDS} for all password managers or ${BANKS} for the banks Othrys knows` }),
    uniqueItems: true,
    affects: ['the windows agents see and control, at their next step'],
  },
  agentProfiles: {
    type: 'object',
    description: 'The profile agents use in a browser that has several. Until you choose one, agents open and see no window of that browser. Works for Chrome, Edge, Brave, Vivaldi and Chromium.',
    default: DEFAULT_SETTINGS.agentProfiles,
    additionalProperties: text({ description: 'The folder of a profile in the browser of that name, such as Profile 1 for Google Chrome' }),
    affects: ['the browser windows agents open and see, at their next step'],
  },
  theme: choice({
    description: 'System follows your computer’s light or dark setting.',
    values: [
      'system',
      'light',
      'dark',
    ],
    default: DEFAULT_SETTINGS.theme,
  }),
  fontSize: fontSize({
    description: 'Project rows, cards and their tags, menus and labels.',
    key: 'fontSize',
  }),
  chatFontSize: fontSize({
    description: 'Messages in Titan’s chat and in task conversations. Task mentions, skills, commands, links and images scale with the text.',
    key: 'chatFontSize',
  }),
  codeFontSize: fontSize({
    description: 'Code blocks, commands and diffs.',
    key: 'codeFontSize',
  }),
  focusMode: bool({
    description: 'Hide tool calls and thinking so conversations read as messages only. A card can still show them on its own.',
    default: DEFAULT_SETTINGS.focusMode,
    affects: [
      'global.toolDetails',
      'global.thinkingDetails',
    ],
  }),
  toolDetails: {
    ...bool({
      description: 'Open tool rows so their input and output show without a click.',
      default: DEFAULT_SETTINGS.toolDetails,
    }),
    requires: ['global.focusMode false'],
  },
  thinkingDetails: {
    ...bool({
      description: 'Open thinking rows so the reasoning shows without a click.',
      default: DEFAULT_SETTINGS.thinkingDetails,
    }),
    requires: ['global.focusMode false'],
  },
  defaultTitanWidth: whole({
    description: 'How wide a Titan’s chat is until you set that Titan’s own width.',
    minimum: VIEW_SIZE_LIMITS.titanWidth.min,
    default: DEFAULT_SETTINGS.defaultTitanWidth,
  }),
  agents: {
    type: 'object',
    description: 'Configured agents, available as agent:<name> accounts. With transport acp the command speaks ACP v1 over stdin and stdout. Otherwise each turn runs the command with its prompt on stdin unless {prompt} is used. Supported command placeholders: {session}, {model}, {effort}, {cwd}, {instructions}.',
    default: {},
    propertyNames: {
      type: 'string',
      pattern: '^[a-z][a-z0-9._-]{0,63}$',
    },
    additionalProperties: {
      type: 'object',
      required: [
        'label',
        'command',
        'models',
      ],
      properties: {
        transport: {
          type: 'string',
          enum: ['acp'],
        },
        label: {
          type: 'string',
          minLength: 1,
        },
        command: {
          type: 'array',
          minItems: 1,
          items: { type: 'string' },
        },
        models: {
          type: 'array',
          minItems: 1,
          items: { type: 'string' },
        },
      },
    },
  },
  titanDefaults: {
    type: 'object',
    description: 'Each new Titan gets its model and effort from its account, then its provider, then the login. All agents run with full access.',
    additionalProperties: true,
    default: DEFAULT_SETTINGS.titanDefaults,
    properties: {
      claude: agentDefaults({
        description: 'New Claude Code Titans',
      }),
      codex: agentDefaults({
        description: 'New Codex Titans',
      }),
      accounts: {
        type: 'object',
        description: 'Overrides of the provider’s entry, by account name',
        propertyNames: text({
          description: 'An account name',
          pattern: NAME,
        }),
        additionalProperties: agentDefaults({
          description: 'New Titans on this account',
        }),
      },
    },
    affects: ['the model and effort of Titans created from now on'],
  },
  doneAfterHours: {
    description: 'Take finished cards off the Titan once they have been in Done this long, in hours; 0 hides them at once and off keeps them. They stay in History and the Oracle. The packages and builds they left behind are removed at the same time.',
    default: DEFAULT_SETTINGS.doneAfterHours,
    oneOf: [
      {
        type: 'string',
        enum: ['off'],
      },
      {
        type: 'number',
        minimum: 0,
        maximum: MAX_DONE_HOURS,
      },
    ],
  },
  oracleRememberFilters: bool({
    description: 'The Oracle opens with the filters it last had instead of only the current Titan’s.',
    default: DEFAULT_SETTINGS.oracleRememberFilters,
  }),
  enterWhileWorking: choice({
    description: 'Send now joins the agent’s running turn; Queue sends when the turn ends. Cmd or Ctrl+Enter does the other, and the send menu offers both. An idle agent gets the message at once either way.',
    values: SEND_WAYS,
    default: DEFAULT_SETTINGS.enterWhileWorking,
  }),
  quotaWarningPercent: whole({
    description: 'Warn once when an account has this percent left in a limit window; 0 turns warnings off.',
    minimum: 0,
    maximum: MAX_QUOTA_WARNING_PERCENT,
    default: DEFAULT_SETTINGS.quotaWarningPercent,
  }),
  titanOrder: titanIds({
    description: 'The Titan list’s order; Titans it does not name go after it.',
    defaults: DEFAULT_SETTINGS.titanOrder,
  }),
  hiddenTitans: titanIds({
    description: 'Titans hidden from the page’s Titan list and switcher. A hidden Titan runs nothing: its session closes and its wakes wait until it is shown again; the owner’s message to it shows it. Its workers keep running.',
    defaults: DEFAULT_SETTINGS.hiddenTitans,
  }),
  logs: choice({
    description: 'Off keeps only warnings and errors in the logs. On writes one line per action. Detailed adds a line for every live chat update and frame, for debugging streaming.',
    values: LOG_MODES,
    default: DEFAULT_SETTINGS.logs,
  }),
  logDays: whole({
    description: 'Days of logs kept, today included; older days are deleted automatically.',
    minimum: 1,
    maximum: MAX_LOG_DAYS,
    default: DEFAULT_SETTINGS.logDays,
  }),
  logMaxMB: whole({
    description: 'The most space the logs take together, in MB. Older days go first; today’s file stays, and past the limit it keeps only warnings and errors.',
    minimum: 1,
    maximum: MAX_LOG_MB,
    default: DEFAULT_SETTINGS.logMaxMB,
  }),
  allowedHosts: {
    type: 'array',
    description: 'Anyone who can reach one of these names gets into Othrys without a password, so list only names you control.',
    items: text({
      description: 'A lowercase host name, with an optional port',
      pattern: HOST_HEADER,
    }),
    uniqueItems: true,
    default: DEFAULT_SETTINGS.allowedHosts,
  },
  runnerPort: whole({
    description: 'The port on 127.0.0.1 where a runner (othrys runner start --hub 127.0.0.1:<port>) dials this server; 0 opens no port. No agent runs in such a runner yet. Read at start.',
    minimum: 0,
    maximum: 65535,
    default: DEFAULT_SETTINGS.runnerPort,
  }),
  agentsInRunner: bool({
    description: 'Run the agents in the runner, a process of its own that Othrys starts, so they work on while Othrys restarts. On by default; false runs them in the server, which cuts their turns when it stops. Read at start.',
    default: DEFAULT_SETTINGS.agentsInRunner,
  }),
  androidRefreshOnUpgrade: bool({
    description: 'After a source upgrade, build and retain the signed Android APK on this computer for in-app updates. Requires JDK 21, Android SDK and the original signing key. Independent of Mac desktopUpdates.',
    default: DEFAULT_SETTINGS.androidRefreshOnUpgrade,
  }),
  desktopRefreshOnUpgrade: bool({
    description: 'After a source upgrade builds successfully on Mac, rebuild and replace an existing /Applications/Othrys.app from the same checkout. Relaunch its window without stopping the service.',
    default: DEFAULT_SETTINGS.desktopRefreshOnUpgrade,
  }),
  desktopUpdates: bool({
    description: 'Download and install Mac app updates from GitHub Releases. Off until Developer ID signing is available. The bundled service restarts only between agent turns; existing source installations are left running.',
    default: DEFAULT_SETTINGS.desktopUpdates,
  }),
  desktopUpdateChannel: choice({
    description: 'Mac app updates follow stable releases by default. Canary opts into prereleases. Independent of the source upgrade channel.',
    values: CHANNEL_OPTIONS,
    default: DEFAULT_SETTINGS.desktopUpdateChannel,
  }),
  desktopStopOnQuit: bool({
    description: 'Stop the Mac app’s bundled Othrys service when quitting the app. Existing installations are never stopped by the app.',
    default: DEFAULT_SETTINGS.desktopStopOnQuit,
  }),
  upgradeChannel: choice({
    description: 'Stable moves /upgrade to the newest release tag, including returning from a newer canary when the target supports this home format and all checkout commits are published on main. Canary follows main. Both channels use the same home.',
    values: CHANNEL_OPTIONS,
    default: DEFAULT_SETTINGS.upgradeChannel,
  }),
  whatsNewSeen: {
    type: 'object',
    description: 'What the What’s new window has shown on this install, on any Titan. A change is new until its key is in notes or its release is at most release.',
    additionalProperties: false,
    required: [
      'release',
      'notes',
      'upgrade',
    ],
    properties: {
      release: {
        type: 'string',
        description: 'The newest release shown, as X.Y.Z, or empty.',
        pattern: '^(?:\\d+\\.\\d+\\.\\d+)?$',
      },
      notes: {
        type: 'array',
        description: 'Keys of shown changes (date and zero-padded pull request number) whose release has not been shown yet.',
        items: {
          type: 'string',
          pattern: SEEN_CHANGE.source,
        },
        uniqueItems: true,
      },
      upgrade: {
        type: 'string',
        description: 'The commit an upgrade would install, as last shown, or empty.',
        pattern: '^(?:[0-9a-f]{40,64})?$',
      },
    },
    default: DEFAULT_SETTINGS.whatsNewSeen,
  },
} satisfies Record<Exclude<keyof Settings, 'helper' | 'helperTurnMinutes' | 'reviewMinutes'>, DescribedSetting>

export const GLOBAL_SCHEMA = noted({ schema: RAW_GLOBAL_SCHEMA })

const HELPER_AGENT: SettingSchema = {
  type: 'object',
  description: 'A chosen helper agent',
  additionalProperties: true,
  required: [
    'harness',
    'model',
  ],
  properties: {
    harness: choice({
      description: 'The harness the helper runs on',
      values: HARNESSES,
    }),
    account: text({
      description: 'A registered account of that harness, under accounts',
      pattern: NAME,
    }),
    model: text({
      description: 'The model the harness runs',
      pattern: AGENT_FLAG,
    }),
    effort: text({
      description: 'The effort the harness takes',
      pattern: AGENT_FLAG,
    }),
    fast: {
      type: 'boolean',
      description: 'Fast mode, where the harness offers it',
    },
  },
}

const HELPER_MODELS_LIST: SettingSchema = {
  type: 'object',
  description: 'Helper models, shaped as a level: the one whose account has the most quota left runs',
  additionalProperties: false,
  required: [
    'effort',
    'models',
  ],
  properties: {
    effort: text({
      description: 'The effort every helper model runs with',
      pattern: AGENT_FLAG,
    }),
    models: {
      type: 'array',
      minItems: 1,
      description: 'The models, each with its harness and model. Their order means nothing.',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['harness'],
        properties: {
          harness: choice({
            description: 'The harness the model runs on',
            values: HARNESSES,
          }),
          account: text({
            description: 'Ignored; kept so older files stay valid. Quota picks among the Titan’s accounts.',
            pattern: NAME,
          }),
          model: text({
            description: 'The model the harness runs; leave it out for the harness default',
            pattern: AGENT_FLAG,
          }),
        },
      },
    },
  },
}

const NON_BLANK = /\S/

const RAW_TITAN_SCHEMA = {
  name: text({
    description: 'The Titan’s name in the Titan list and its chat.',
    pattern: NON_BLANK,
  }),
  icon: choice({
    description: 'The Titan’s icon; leave it out for the Titan mark.',
    values: TITAN_ICONS,
  }),
  folders: {
    type: 'array',
    description: 'The folders this Titan works in, absolute or under ~. Each covers everything inside it, and a folder may stand at more than one Titan. A task does not start in a folder that only other Titans have, and their agents’ files stay closed to this one’s.',
    items: {
      type: 'string',
      pattern: HOME_OR_ABSOLUTE.source,
    },
    uniqueItems: true,
    affects: ['where this Titan’s workers may start, and which files its agents may open'],
  },
  accounts: {
    type: 'array',
    description: 'The accounts this Titan and its workers may use. Leave it out for every registered account; an empty list starts nothing. Their order means nothing.',
    items: {
      type: 'string',
      pattern: NAME.source,
    },
    uniqueItems: true,
    affects: ['which accounts this Titan’s workers may start on'],
    requires: ['accounts.<account> registered, for each account it names'],
  },
  command: {
    type: 'string',
    description: 'A shell command that starts the Titan’s workers instead of Othrys hosting them.',
  },
  commandOwnsFolder: {
    ...bool({
      description: 'The command makes its own folder, so starts through it skip the task copy.',
      default: false,
    }),
    requires: ['command'],
  },
  helper: {
    description: 'A lower-cost agent that handles this Titan’s routine worker updates and passes decisions to it: auto picks a lighter model on Titan’s harness; one agent runs that agent; an effort with models runs the one whose account has the most quota left. It cannot be turned off: off, kept from older files, reads as auto.',
    default: DEFAULT_SETTINGS.helper,
    oneOf: [
      {
        type: 'string',
        enum: [
          'auto',
          'off',
        ],
      },
      HELPER_AGENT,
      HELPER_MODELS_LIST,
    ],
    requires: ['accounts.<account> registered for its harness, when one agent names one'],
  },
  helperTurnMinutes: whole({
    description: 'Maximum duration of each routine helper turn for this Titan, in minutes. Read at the start of each turn; a turn that reaches the limit stops and hands its batch back to Titan.',
    minimum: 1,
    maximum: MAX_TIMER_MINUTES,
    default: DEFAULT_SETTINGS.helperTurnMinutes,
  }),
  reviewMinutes: {
    type: 'number',
    description: 'How soon to check a worker that reported done without an outcome, in minutes; 0 turns this off. Declared waits get one check at their until time, or after four hours.',
    minimum: 0,
    maximum: MAX_TIMER_MINUTES,
    default: DEFAULT_SETTINGS.reviewMinutes,
    affects: ['periodic review of this Titan’s tasks'],
  },
  deslop: bool({
    description: 'Reviews with deslop for this Titan’s tasks, in projects that use it. Off, workers are told not to run it, and cards and merges say nothing about it. A task’s own choice wins.',
    default: true,
  }),
  computer: {
    ...bool({
      description: 'This Titan’s tasks may control windows on this computer. Paying, sending to people, deleting, creating accounts and accepting terms still need your own words. On a Mac only, for agents on Claude Code, Codex and those that take MCP servers by address.',
      default: false,
    }),
    affects: ['the tools of agents that start from then on'],
    requires: ['the driver and its two switches in the Mac’s System Settings, both through othrys computer --on'],
  },
  memoryTokens: whole({
    description: 'The most estimated tokens of memory a session of this Titan starts with: the owner file and the Titan’s own file together. An inscribe pass over it must ask you before it can finish.',
    minimum: 1,
    default: START_MEMORY_TOKENS,
  }),
} satisfies Record<string, DescribedSetting>

export const TITAN_SCHEMA = noted({ schema: RAW_TITAN_SCHEMA })

const PROJECT_SCHEMA: Record<string, SettingSchema> = {
  repo: {
    ...text({
      description: 'The project’s repository folder, an absolute path. A project without one only tracks, asks about and closes its tasks.',
      pattern: /^\//,
    }),
    affects: ['task copies, pull request follow-up, landing and merging for the project'],
  },
  github: {
    type: 'array',
    description: 'The GitHub repositories, as owner/repo, whose pull requests belong to this project. List each repository once, regardless of case. If multiple projects claim a repository, its pull requests are not assigned automatically.',
    items: text({
      description: 'A GitHub repository as owner/repo',
      pattern: /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/,
    }),
    uniqueItems: true,
  },
  titans: {
    ...titanIds({ description: 'The Titans that show the project’s row; an empty list detaches it everywhere and keeps its settings.' }),
    affects: ['which Titans’ rows, memory lists and task pickers show the project'],
  },
  landing: {
    ...choice({
      description: 'How a task’s work lands: pr through a pull request, branch as a commit on the task’s branch that the base fast-forwards to.',
      values: LANDINGS,
      default: 'pr',
    }),
    requires: ['repo'],
  },
  merge: {
    ...choice({
      description: 'Who merges: owner (you), titan once every check is green, or auto, where Othrys merges a pull request by itself once every check is green, without waking Titan. Leaving it out reads as owner.',
      values: MERGERS,
      default: 'owner',
    }),
    requires: [
      'repo',
      'landing pr, for auto',
    ],
    affects: ['automatic merging and the worker brief’s landing line'],
  },
  copy: {
    ...text({
      description: 'A shell command run in the repo that makes a task’s copy and prints its path; leave it out to copy with git worktree.',
      pattern: NON_BLANK,
    }),
    requires: ['repo'],
  },
  install: {
    ...text({
      description: 'A shell command run in a task’s copy that installs the project’s packages. After about a day without work, Othrys removes the packages and builds of a task’s copy, and runs this before its agent starts again. Leave it out to install what the copy’s lock file asks for.',
      pattern: NON_BLANK,
    }),
    requires: ['repo'],
    affects: ['which packages an idle task’s copy gives back: without a command or a lock file they stay'],
  },
  deslop: bool({
    description: 'Reviews with deslop, when the repository uses it. Off, workers are told not to run it, and cards and merges say nothing about it. A task’s own choice wins. GitHub may still ask for the deslop check before a merge.',
    default: true,
  }),
  memoryTokens: whole({
    description: 'The most estimated tokens this project’s memory file may hold. An inscribe pass over it must ask you before it can finish.',
    minimum: 1,
    default: PROJECT_MEMORY_TOKENS,
  }),
  startCommand: {
    type: 'object',
    description: 'A named command that starts this project’s workers.',
    additionalProperties: true,
    required: [
      'name',
      'command',
    ],
    properties: {
      name: text({
        description: 'The command’s name in the task composer',
        pattern: NON_BLANK,
      }),
      command: text({
        description: 'The shell command',
        pattern: NON_BLANK,
      }),
      bringsOwnFolder: bool({
        description: 'The command makes its own folder, so the task gets no copy',
        default: false,
      }),
    },
    requires: ['repo'],
  },
}

const object = ({
  description,
  properties,
}: {
  description: string
  properties: Record<string, SettingSchema>
}): SettingSchema => ({
  type: 'object',
  description,
  additionalProperties: true,
  properties,
})

export const SETTINGS_SCHEMA: SettingsRoot = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  title: 'Othrys settings.json',
  type: 'object',
  description: 'Every Othrys setting. Unknown fields are preserved for compatibility with newer versions. Othrys validates known fields, applies each valid edit at once, keeps the last valid settings while an edit is invalid, and records each applied change in settings-changes.jsonl.',
  additionalProperties: true,
  'x-sections': SETTINGS_SECTIONS,
  'x-widgets': PAGE_WIDGETS,
  properties: {
    $schema: {
      type: 'string',
      description: 'This schema’s path, which Othrys writes so editors and agents can find it.',
    },
    global: object({
      description: 'The settings every Titan shares.',
      properties: GLOBAL_SCHEMA,
    }),
    titans: {
      type: 'object',
      description: 'Each Titan’s own settings, by Titan id.',
      propertyNames: text({
        description: 'A Titan id',
        pattern: TITAN_ID,
      }),
      additionalProperties: object({
        description: 'One Titan’s settings',
        properties: TITAN_SCHEMA,
      }),
    },
    ...noted({
      schema: {
        dispatch: {
          type: 'object',
          description: 'Which agent and login each worker and Titan gets. Titan can update these settings and records each change in chat. Workers start by level; run `othrys dispatch` to list each level and which agent it starts now. rules and default are optional.',
          properties: {
            helper: {
              description: 'The routine helper of every Titan: auto, or an effort with models like a level, of which the one with the most quota left runs. While unset, each Titan’s own helper setting applies.',
              oneOf: [
                {
                  type: 'string',
                  enum: ['auto'],
                },
                HELPER_MODELS_LIST,
              ],
            },
            levels: {
              type: 'object',
              description: 'What each level runs. Names and descriptions are fixed in Othrys; there is no default level.',
              propertyNames: {
                type: 'string',
                enum: LEVELS,
              },
              additionalProperties: {
                type: 'object',
                required: [
                  'effort',
                  'models',
                ],
                properties: {
                  when: {
                    type: 'string',
                    description: 'Ignored; kept so older files stay valid. Each level’s description lives in Othrys.',
                  },
                  effort: {
                    type: 'string',
                    minLength: 1,
                    description: 'The effort all of the level’s models run with',
                  },
                  models: {
                    type: 'array',
                    minItems: 1,
                    description: 'The models, each with its harness and model. Their order means nothing: a start takes the one whose account has the most quota left, among the accounts of the Titan. An account or effort set on one of them is ignored; only a model with harness agent names its account, which says which configured command it is.',
                    items: {
                      type: 'object',
                      required: ['harness'],
                      properties: {
                        harness: {
                          type: 'string',
                          enum: HARNESSES,
                        },
                      },
                    },
                  },
                },
              },
            },
          },
          affects: ['which harness, model and account new workers start on, and which harness and account new Titans start on'],
        },
        accounts: {
          type: 'object',
          description: ACCOUNTS_DESCRIPTION,
          propertyNames: text({
            description: 'An account name',
            pattern: NAME,
          }),
          additionalProperties: {
            type: 'object',
            description: 'One login',
            additionalProperties: true,
            required: [
              'provider',
              'folder',
            ],
            properties: {
              provider: choice({
                description: 'The harness this login is for',
                values: HARNESSES,
              }),
              folder: text({ description: 'The login folder, such as ~/.claude' }),
              label: {
                ...text({ description: 'A name to show instead of the account name' }),
                maxLength: ACCOUNT_LABEL_MAX,
              },
            },
          },
        },
      },
    }),
    projects: {
      type: 'object',
      description: 'The projects by name, the same name as each one’s memory file, projects/<name>/memory.md.',
      propertyNames: {
        type: 'string',
        pattern: NON_BLANK.source,
      },
      additionalProperties: {
        ...object({
          description: 'One project',
          properties: PROJECT_SCHEMA,
        }),
        dependentRequired: Object.fromEntries([
          'landing',
          'merge',
          'copy',
          'install',
          'startCommand',
        ].map(key => [
          key,
          ['repo'],
        ])),
      },
    },
  },
}
