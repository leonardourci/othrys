import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { TitanError } from '#store/errors.ts'
import { othrysHome } from '#store/storage.ts'
import type { Harness } from '#integrations/hooks/observe.ts'

const SCRIPT = 'othrys-hook.sh'
const SCRIPT_SOURCE = join(
  import.meta.dirname,
  '..',
  '..',
  'setup',
  'hooks',
  SCRIPT,
)
// KEEP: Worktree hooks would replace Claude Code's built-in worktree handling.
export const HOOK_HARNESSES = [
  'claude',
  'codex',
] as const
export type HookHarness = (typeof HOOK_HARNESSES)[number]
const EVENTS: Record<HookHarness, string[]> = {
  claude: [
    'SessionStart',
    'UserPromptSubmit',
    'PreToolUse',
    'PostToolUse',
    'PostToolUseFailure',
    'Notification',
    'SubagentStart',
    'SubagentStop',
    'PostCompact',
    'Stop',
    'StopFailure',
    'SessionEnd',
    'PostModelSwitch',
  ],
  codex: [
    'SessionStart',
    'UserPromptSubmit',
    'PreToolUse',
    'PostToolUse',
    'SubagentStart',
    'SubagentStop',
    'PostCompact',
    'Stop',
    'Interrupt',
    'SessionEnd',
  ],
}
// Codex caps SessionEnd and Interrupt hooks at 3 seconds; the script takes milliseconds, and
// the session-start summary well under a second.
const TIMEOUT_SECONDS = 3

interface Handler {
  type?: string
  command?: unknown
  [field: string]: unknown
}
interface Group {
  matcher?: string
  hooks?: Handler[]
  [field: string]: unknown
}
type Config = { hooks?: Record<string, Group[]> } & Record<string, unknown>

function configPath({ harness }: { harness: HookHarness }): string {
  if (harness === 'claude') {
    return join(
      process.env.CLAUDE_CONFIG_DIR || join(
        homedir(),
        '.claude',
      ),
      'settings.json',
    )
  }

  return join(
    process.env.CODEX_HOME || join(
      homedir(),
      '.codex',
    ),
    'hooks.json',
  )
}

// A built install passes its folder, whose path stays the same across upgrades, and the hook runs the active build's summary.
const CONTEXT_ENTRY = import.meta.url.endsWith('.ts') ? join(
  import.meta.dirname,
  'hook-context.ts',
) : join(
  import.meta.dirname,
  '..',
  '..',
)

function scriptPath(): string {
  return join(
    othrysHome(),
    'hooks',
    SCRIPT,
  )
}

function quote({ value }: { value: string }): string {
  return `'${value.replace(
    /'/g,
    '\'\\\'\'',
  )}'`
}

function isOthrys({ handler }: { handler: Handler }): boolean {
  return typeof handler.command === 'string' && /\/othrys-hook\.sh(?:['"\s]|$)/.test(handler.command)
}

function readConfig({ path }: { path: string }): Config {
  if (!existsSync(path)) {
    return {}
  }

  let config: unknown

  try {
    config = JSON.parse(readFileSync(
      path,
      'utf8',
    ))
  } catch (error) {
    throw new TitanError({
      message: `cannot read ${path}: ${(error as Error).message}`,
      code: 'VALIDATION_ERROR',
      help: ['Fix the JSON by hand, then rerun'],
    })
  }

  const hooks = (config as Config | null)?.hooks
  const isObject = ({ value: v }: { value: unknown }) => typeof v === 'object' && v !== null && !Array.isArray(v)

  if (!isObject({ value: config }) || (hooks !== undefined && !isObject({ value: hooks }))) {
    throw new TitanError({
      message: `${path} is not a hook config object`,
      code: 'VALIDATION_ERROR',
      help: ['Fix it by hand, then rerun'],
    })
  }

  return config as Config
}

// The config with each event's first Othrys handler updated in place and any other Othrys
// handler taken out; Othrys entries still missing are appended. Removing takes them all out.
function merged({
  config,
  harness,
  remove,
  runtime,
}: {
  config: Config
  harness: HookHarness
  remove: boolean
  runtime: string
}): Config {
  const wanted = new Map(
    remove
      ? []
      : EVENTS[harness].map(event => [
        event,
        {
          type: 'command',
          command: `${runtime}${quote({ value: scriptPath() })} ${harness} ${event}${event === 'SessionStart' ? ` ${quote({ value: CONTEXT_ENTRY })}` : ''}`,
          timeout: TIMEOUT_SECONDS,
        },
      ]),
  )
  const hooks: Record<string, Group[]> = {}

  for (const [
    event,
    groups,
  ] of Object.entries(config.hooks ?? {})) {
    if (!Array.isArray(groups)) {
      hooks[event] = groups
      continue
    }

    const kept = groups.flatMap(group => {
      if (!Array.isArray(group?.hooks) || !group.hooks.some(handler => isOthrys({ handler }))) {
        return [group]
      }

      const handlers = group.hooks.flatMap(h => {
        if (!isOthrys({ handler: h })) {
          return [h]
        }

        const want = wanted.get(event)

        // Othrys groups match every tool, so one left from a version with a matcher is replaced.
        if (!want || group.matcher !== undefined) {
          return []
        }

        wanted.delete(event)

        return [
          {
            ...h,
            ...want,
          },
        ]
      })

      return handlers.length ? [
        {
          ...group,
          hooks: handlers,
        },
      ] : []
    })

    if (kept.length) {
      hooks[event] = kept
    }
  }

  for (const [
    event,
    handler,
  ] of wanted) {
    hooks[event] = [
      ...(hooks[event] ?? []),
      { hooks: [handler] },
    ]
  }

  const next: Config = {
    ...config,
    hooks,
  }

  if (Object.keys(hooks).length === 0) {
    delete next.hooks
  }

  return next
}

export interface SetupResult {
  harness: Harness
  config: string
  change: 'installed' | 'removed' | 'unchanged'
}

export function hookStatus(): 'current' | 'outdated' | 'missing' {
  if (!existsSync(scriptPath())) {
    return 'missing'
  }

  return readFileSync(scriptPath()).equals(readFileSync(SCRIPT_SOURCE)) ? 'current' : 'outdated'
}

export function setupHooks(
  {
    harness,
    opts,
    runtime = process.env.ELECTRON_RUN_AS_NODE === '1'
      ? `ELECTRON_RUN_AS_NODE=1 OTHRYS_NODE=${quote({ value: process.execPath })} `
      : '',
  }: {
    harness: HookHarness
    opts: {
      remove: boolean
      preview: boolean
    }
    // What runs before the script in each command, such as the desktop app's bundled Node.
    runtime?: string
  },
): SetupResult {
  const path = configPath({ harness })
  const config = readConfig({ path })
  const next = merged({
    config,
    harness,
    remove: opts.remove,
    runtime,
  })
  const changed = JSON.stringify(next) !== JSON.stringify(config)

  if (!opts.preview && !opts.remove) {
    mkdirSync(
      dirname(scriptPath()),
      { recursive: true },
    )
    copyFileSync(
      SCRIPT_SOURCE,
      scriptPath(),
    )
    chmodSync(
      scriptPath(),
      0o755,
    )
  }

  if (changed && !opts.preview) {
    mkdirSync(
      dirname(path),
      { recursive: true },
    )
    const target = existsSync(path) ? realpathSync(path) : path
    const tmp = `${target}.othrys-${process.pid}`
    writeFileSync(
      tmp,
      `${JSON.stringify(
        next,
        null,
        2,
      )}\n`,
    )
    renameSync(
      tmp,
      target,
    )
  }

  return {
    harness,
    config: path,
    change: changed ? (opts.remove ? 'removed' : 'installed') : 'unchanged',
  }
}

export function detectedHarnesses(): HookHarness[] {
  return HOOK_HARNESSES.filter(h => existsSync(dirname(configPath({ harness: h }))))
}

// Brings the hooks installed for this home up to this build at server start, so an upgrade never leaves
// a stale command behind. Hooks of another home and harnesses without Othrys hooks stay as they are.
export function refreshInstalledHooks() {
  const script = quote({ value: scriptPath() })

  for (const harness of HOOK_HARNESSES) {
    const command = Object.values(readConfig({ path: configPath({ harness }) }).hooks ?? {})
      .flatMap(groups => Array.isArray(groups) ? groups : [])
      .flatMap(group => Array.isArray(group?.hooks) ? group.hooks : [])
      .find(handler => isOthrys({ handler }))?.command as string | undefined
    const start = command?.indexOf(script) ?? -1

    if (start >= 0) {
      setupHooks({
        harness,
        opts: {
          remove: false,
          preview: false,
        },
        runtime: command!.slice(
          0,
          start,
        ),
      })
    }
  }
}
