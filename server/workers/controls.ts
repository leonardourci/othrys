import { fastWord } from './transcript-content.ts'
import type { ReplyRoute } from './reply-route.ts'

export type Key = 'shift-tab' | 'shift-up' | 'shift-down'
export const KEY_LABEL: Record<Key, string> = {
  'shift-tab': 'Shift+Tab',
  'shift-up': 'Shift+Up',
  'shift-down': 'Shift+Down',
}

// set: an Othrys-hosted agent takes the value directly, nothing typed.
export type ControlInput =
  | {
    text: string
    confirm?: boolean
  }
  | { key: Key }
  | { set: string }

export interface ControlOption {
  value: string
  label: string
  input: ControlInput
}

export interface Control {
  setting: string
  options: ControlOption[]
  // How the session's next report confirms an option: its value reads back exactly
  // ("equals"), the reported value contains it ("includes", a model alias such as
  // opus for claude-opus-5-5), or the setting differs from before ("changes").
  confirm: 'equals' | 'includes' | 'changes'
}

export interface Controls {
  name: string
  controls: Control[]
  note?: string
}

const typed = ({
  values,
  command,
  confirm,
}: {
  values: string[]
  command: string
  confirm?: boolean
}): ControlOption[] => values.map(value => ({
  value,
  label: value,
  input: {
    text: `/${command} ${value}`,
    ...(confirm ? { confirm } : {}),
  },
}))

const HARNESS_CONTROLS: Record<string, Controls> = {
  'claude-code': {
    name: 'Claude Code',
    controls: [
      {
        setting: 'model',
        confirm: 'includes',
        options: typed({
          values: [
            'opus',
            'sonnet',
            'haiku',
            'fable',
          ],
          command: 'model',
          confirm: true,
        }),
      },
      {
        setting: 'effort',
        confirm: 'equals',
        options: typed({
          values: [
            'low',
            'medium',
            'high',
            'xhigh',
            'max',
          ],
          command: 'effort',
          confirm: true,
        }),
      },
      {
        setting: 'fast',
        confirm: 'equals',
        options: typed({
          values: [
            'on',
            'off',
          ],
          command: 'fast',
        }),
      },
    ],
    note: 'Claude Code also saves a model, effort or fast mode set here as your default for new sessions.',
  },
  'codex': {
    name: 'Codex',
    controls: [
      {
        setting: 'effort',
        confirm: 'changes',
        options: [
          {
            value: 'lower',
            label: 'Lower',
            input: { key: 'shift-down' },
          },
          {
            value: 'raise',
            label: 'Raise',
            input: { key: 'shift-up' },
          },
        ],
      },
      {
        setting: 'fast',
        confirm: 'changes',
        options: [
          {
            value: 'toggle',
            label: 'Toggle',
            input: { text: '/fast' },
          },
        ],
      },
      {
        setting: 'collaboration',
        confirm: 'changes',
        options: [
          {
            value: 'toggle',
            label: 'Toggle plan',
            input: { key: 'shift-tab' },
          },
        ],
      },
    ],
    note: 'Codex picks its model in its own /model picker, so change it in the session. /fast exists only for models with a Fast tier and Codex saves it as your default; Shift+Tab works only between turns.',
  },
}

const set = ({
  values,
  labels = {},
}: {
  values: string[]
  labels?: Record<string, string>
}): ControlOption[] => values.map(value => ({
  value,
  label: labels[value] ?? value,
  input: { set: value },
}))

const HOSTED_CLAUDE: Controls = {
  name: 'Claude Code',
  controls: [
    {
      setting: 'model',
      confirm: 'includes',
      options: set({
        values: [
          'opus',
          'sonnet',
          'haiku',
          'fable',
        ],
      }),
    },
    {
      setting: 'effort',
      confirm: 'equals',
      options: set({
        values: [
          'low',
          'medium',
          'high',
          'xhigh',
          'max',
        ],
      }),
    },
  ],
  note: 'Othrys runs this agent, so a change applies to this session only and is kept for its next turns.',
}

const HOSTED_CODEX: Controls = {
  name: 'Codex',
  controls: [
    {
      setting: 'model',
      confirm: 'equals',
      options: set({
        values: [
          'gpt-6.1-sol',
          'gpt-6-astra',
          'gpt-6-sol',
          'gpt-6-luna',
        ],
      }),
    },
    {
      setting: 'effort',
      confirm: 'equals',
      options: set({
        values: [
          'low',
          'medium',
          'high',
          'xhigh',
        ],
      }),
    },
  ],
  note: 'Othrys keeps these settings for the next turn.',
}

// Pi's model names depend on the providers its login has, so a model is picked from its catalog, not from a fixed list.
const HOSTED_PI: Controls = {
  name: 'Pi',
  controls: [
    {
      setting: 'effort',
      confirm: 'equals',
      options: set({
        values: [
          'off',
          'minimal',
          'low',
          'medium',
          'high',
          'xhigh',
          'max',
        ],
      }),
    },
  ],
  note: 'Othrys runs this agent, so a change applies to this session only and is kept for its next turns.',
}

export function harnessControls({
  provider,
  hosted = false,
}: {
  provider?: string
  hosted?: boolean
}): Controls | undefined {
  if (hosted && provider === 'claude-code') {
    return HOSTED_CLAUDE
  }

  if (hosted && provider === 'codex') {
    return HOSTED_CODEX
  }

  if (hosted && provider === 'pi') {
    return HOSTED_PI
  }

  return provider === undefined ? undefined : HARNESS_CONTROLS[provider]
}

export function findOption({
  provider,
  setting,
  value,
  hosted = false,
}: {
  provider: string | undefined
  setting: string
  value: string
  hosted?: boolean
}): {
  control: Control
  option: ControlOption
} | undefined {
  const harness = harnessControls({
    provider,
    hosted,
  })
  const control = harness?.controls.find(c => c.setting === setting)
  const option = control?.options.find(o => o.value === value)

  return control && option ? {
    control,
    option,
  } : undefined
}

export function inputReason({
  kind,
  input,
}: {
  kind: ReplyRoute['kind']
  input: ControlInput
}): string | undefined {
  if ((kind === 'othrys') !== ('set' in input)) {
    return kind === 'othrys' ? 'Othrys sets this agent\'s settings directly.' : 'Only an agent Othrys runs takes this setting directly.'
  }

  if (!('key' in input)) {
    return undefined
  }

  const key = KEY_LABEL[input.key]

  switch (kind) {
    case 'terminal-app': return `Terminal types whole lines, so Othrys cannot press ${key} there.`
    case 'herdr': return `Othrys does not press keys such as ${key} in Herdr yet.`
    default: return undefined
  }
}

export function confirms({
  control,
  option,
  before,
  after,
}: {
  control: Control
  option: ControlOption
  before: string | undefined
  after: string | undefined
}): boolean {
  if (after === undefined) {
    return false
  }

  // Fast is stored as true or false; the control's values are the owner's on and off.
  const seen = control.setting === 'fast' ? fastWord({ value: after }) : after

  switch (control.confirm) {
    case 'equals': return seen === option.value
    case 'includes': return after.includes(option.value)
    default: return after !== before
  }
}
