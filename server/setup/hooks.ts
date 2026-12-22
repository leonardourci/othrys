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

const INSTALLATION_FOLDER = join(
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

function installedCommand({ config, script }: { config: Config, script: string }): string | undefined {
  return Object.values(config.hooks ?? {})
    .flatMap(groups => Array.isArray(groups) ? groups : [])
    .flatMap(group => Array.isArray(group?.hooks) ? group.hooks : [])
    .map(handler => handler.command)
    .find((command): command is string => typeof command === 'string' && command.includes(script))
}

// The config with each event's first Othrys handler updated in place and any other Othrys
// handler taken out; Othrys entries still missing are appended. Removing takes them all out.
function merged({
  config,
  harness,
  remove,
  runtime,
  installedScript,
}: {
  config: Config
  harness: HookHarness
  remove: boolean
  runtime: string
  installedScript?: string
}): Config {
  const matches = ({ handler }: { handler: Handler }) => isOthrys({ handler }) && (
    installedScript === undefined || (handler.command as string).includes(installedScript)
  )
  const wanted = new Map(
    remove
      ? []
      : EVENTS[harness].map(event => [
        event,
        {
          type: 'command',
          command: `${runtime}${quote({ value: scriptPath() })} ${harness} ${event}${event === 'SessionStart' ? ` ${quote({ value: INSTALLATION_FOLDER })}` : ''}`,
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
      if (!Array.isArray(group?.hooks) || !group.hooks.some(handler => matches({ handler }))) {
        return [group]
      }

      const handlers = group.hooks.flatMap(h => {
        if (!matches({ handler: h })) {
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
    installedScript,
    checkInstalled = false,
    runtime = process.env.ELECTRON_RUN_AS_NODE === '1'
      ? `ELECTRON_RUN_AS_NODE=1 OTHRYS_NODE=${quote({ value: process.execPath })} `
      : '',
  }: {
    harness: HookHarness
    opts: {
      remove: boolean
      preview: boolean
    }
    runtime?: string
    installedScript?: string
    checkInstalled?: boolean
  },
): SetupResult {
  const path = configPath({ harness })
  const config = readConfig({ path })
  if (checkInstalled) {
    installedScript = quote({ value: scriptPath() })
    const command = installedCommand({ config, script: installedScript })
    if (command) {
      runtime = command.slice(0, command.indexOf(installedScript))
    }
  }
  const next = merged({
    config,
    harness,
    remove: opts.remove,
    runtime,
    installedScript,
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

export function refreshInstalledHooks() {
  const script = quote({ value: scriptPath() })

  for (const harness of HOOK_HARNESSES) {
    const config = readConfig({ path: configPath({ harness }) })
    const command = installedCommand({ config, script })

    if (command) {
      setupHooks({
        harness,
        opts: {
          remove: false,
          preview: false,
        },
        installedScript: script,
        runtime: command.slice(
          0,
          command.indexOf(script),
        ),
      })
    }
  }
}
