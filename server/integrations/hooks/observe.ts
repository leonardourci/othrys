import { basename } from 'node:path'
import { terminalFacts } from '#workers/reply-route.ts'
import { hookSettings } from './settings.ts'

import type { Harness } from '#workers/providers.ts'

export { HARNESSES, type Harness } from '#workers/providers.ts'
export const TERMINAL_EVENTS = [
  'SessionStart',
  'UserPromptSubmit',
]

export interface HookEnvelope {
  v: 1
  id: string
  at: string
  harness: Harness
  event: string
  terminal?: unknown
  // OTHRYS_TASK of a session Othrys started: its task id, or $titan for the Titan.
  task?: unknown
  payload: unknown
}

export interface Observation {
  // Suffix for the event id, so each observation from one hook call dedupes on its own.
  id: string
  key: string
  card: Record<string, unknown>
  ifMissing?: boolean
  // A pull request URL seen in a command's output: a refresh hint, not its state.
  link?: string
}

const PROVIDER: Record<Harness, string> = {
  claude: 'claude-code',
  codex: 'codex',
  pi: 'pi',
  agent: 'agent',
}
const PR_COMMANDS = [
  'gh pr create',
  'gh-axi pr create',
]
const PR_URL = /https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+/

type Turn = 'working' | 'finished' | 'ended'

export function isHookEnvelope({ value }: { value: Record<string, unknown> }): boolean {
  return 'harness' in value
}

function str({ value }: { value: unknown }): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value : undefined
}

// Cut on code points, so an emoji at the cut never leaves half of its surrogate pair.
function cut({
  text,
  max,
}: {
  text: string
  max: number
}): string {
  const points = Array.from(text)

  return points.length > max ? `${points.slice(
    0,
    max - 1,
  ).join('')}…` : text
}

function commandText({ input }: { input: unknown }): string | undefined {
  const command = (input as { command?: unknown } | null)?.command

  if (!Array.isArray(command)) {
    return str({ value: command })
  }

  // Codex may send argv, such as ["bash", "-lc", "pnpm run deploy"]: the shell's own command string.
  const args = command.filter((c): c is string => typeof c === 'string')
  const flag = args.findIndex(a => /^-[a-z]*c$/.test(a))

  return flag >= 0 ? args[flag + 1] : args.join(' ')
}

function createsPr({ payload }: { payload: Record<string, unknown> }): boolean {
  return (commandText({ input: payload.tool_input }) ?? '').split(/&&|\|\||[;|\n]/).some(part => {
    const words = part.trim().replace(
      /\s+/g,
      ' ',
    )

    return PR_COMMANDS.some(command => words === command || words.startsWith(`${command} `))
  })
}

// Claude Code's response also holds diffs of the files a command changed, whose links are not the command's.
function printed({ response }: { response: unknown }): string {
  const stdout = (response as { stdout?: unknown } | null | undefined)?.stdout

  return typeof stdout === 'string' ? stdout : JSON.stringify(response ?? '')
}

// Claude Code stops its turn while background agents still work, and wakes for another when they finish.
function backgroundAgentRunning({ payload }: { payload: Record<string, unknown> }): boolean {
  const tasks = Array.isArray(payload.background_tasks) ? payload.background_tasks : []

  return tasks.some((task: { type?: unknown } | null) => task?.type === 'subagent')
}

interface Signal {
  activity?: Turn
}

function signal({
  event,
  payload,
}: {
  event: string
  payload: Record<string, unknown>
}): Signal | undefined {
  switch (event) {
    case 'SessionStart':
      return str({ value: payload.source }) === 'compact' ? {} : { activity: 'finished' }
    case 'UserPromptSubmit':
    case 'PreToolUse':
    case 'PostToolUse':
    case 'SubagentStart':
      return { activity: 'working' }
    case 'PostToolUseFailure':
      return { activity: payload.is_interrupt === true ? 'finished' : 'working' }
    case 'Notification':
      switch (payload.notification_type) {
        case 'permission_prompt':
        case 'agent_needs_input':
        case 'elicitation_dialog':
        case 'elicitation_url_dialog':
          return { activity: 'working' }
        case 'idle_prompt':
          return { activity: 'finished' }
        default:
          return undefined
      }
    case 'Stop':
      return { activity: backgroundAgentRunning({ payload }) ? 'working' : 'finished' }
    case 'StopFailure':
    case 'Interrupt':
    case 'SubagentStop':
      return { activity: 'finished' }
    case 'SessionEnd':
      return { activity: 'ended' }
    case 'PostModelSwitch':
    case 'PostCompact':
      return {}
    default:
      return undefined
  }
}

const TITLE_MAX = 100

function promptTitle({ prompt }: { prompt: unknown }): string | undefined {
  const line = str({ value: prompt })?.split('\n')
    .map(l => l.trim())
    .find(l => l !== '')

  return line && cut({
    text: line,
    max: TITLE_MAX,
  })
}

export function observe({ envelope }: { envelope: HookEnvelope }): Observation[] {
  const payload = envelope.payload

  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
    return []
  }

  const p = payload as Record<string, unknown>
  const sessionId = str({ value: p.session_id })
  const agentId = str({ value: p.agent_id })
  const found = signal({
    event: envelope.event,
    payload: p,
  })

  // Claude Code runs helper agents with an empty agent type (session titles, prompt
  // suggestions, compaction) that its own interface never shows.
  if (!sessionId || !found || (agentId && envelope.harness === 'claude' && p.agent_type === '')) {
    return []
  }

  const provider = PROVIDER[envelope.harness]
  const parentKey = `${envelope.harness}:${sessionId}`
  const source = ({ objectId }: { objectId: string }) => ({
    adapter: 'hooks',
    instanceId: envelope.harness,
    objectId,
    observedAt: envelope.at,
  })
  const cwd = str({ value: p.cwd })
  const agent = ({ extra }: { extra: Record<string, unknown> }) =>
    Object.fromEntries(
      Object.entries({
        provider,
        sessionId,
        ...extra,
        cwd,
      })
        .filter(([
          , v,
        ]) => v !== undefined),
    )

  const prompt = envelope.event === 'UserPromptSubmit' ? promptTitle({ prompt: p.prompt }) : undefined
  const folder = cwd && basename(cwd)
  const autoTitle = prompt
    ? {
      from: 'prompt',
      text: prompt,
    }
    : folder ? {
      from: 'folder',
      text: folder,
    } : undefined
  const session = {
    source: source({ objectId: sessionId }),
    agent: agent({ extra: { transcriptPath: str({ value: p.transcript_path }) } }),
    ...(autoTitle ? { autoTitle } : {}),
  }
  const subagentEnded = envelope.event === 'SubagentStop' && agentId !== undefined
  const observed = subagentEnded ? 'ended' : found.activity
  const activity = observed ? { activity: observed } : {}
  const out: Observation[] = []
  let key = parentKey
  const recordedTerminal = TERMINAL_EVENTS.includes(envelope.event)
  const terminal = recordedTerminal ? terminalFacts({ value: envelope.terminal }) : undefined
  let card: Record<string, unknown> = {
    ...session,
    ...activity,
    ...(terminal || recordedTerminal ? { terminal: terminal ?? {} } : {}),
  }

  if (agentId) {
    out.push({
      id: 'parent',
      key: parentKey,
      card: session,
      ifMissing: true,
    })
    key = `${parentKey}/${agentId}`
    const agentType = str({ value: p.agent_type })
    card = {
      source: source({ objectId: `${sessionId}/${agentId}` }),
      agent: agent({
        extra: {
          agentId,
          agentType,
          transcriptPath: str({ value: p.agent_transcript_path }),
        },
      }),
      autoTitle: {
        from: 'agent',
        text: `${agentType ?? 'Subagent'} ${agentId.slice(-4)}`,
      },
      parent: parentKey,
      ...activity,
    }
  }

  const settings = hookSettings({ payload: p })

  if (settings) {
    card.settings = settings
  }

  const observation: Observation = {
    id: '',
    key,
    card,
  }

  if (envelope.event === 'PostToolUse' && createsPr({ payload: p })) {
    const url = PR_URL.exec(printed({ response: p.tool_response }))?.[0]

    if (url) {
      observation.link = url
    }
  }

  out.push(observation)

  return out
}
