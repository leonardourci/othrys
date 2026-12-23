import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { log } from '#core/diagnostics.ts'
import { readSettingsFile } from '#settings/file.ts'
import { TitanError } from '#store/errors.ts'
import { othrysHome } from '#store/storage.ts'
import { defaultLogin, loginFolder } from '#workers/dispatch-config.ts'
import type { Harness } from '#integrations/hooks/observe.ts'
import { hookProgramPath, installHookProgram } from './hook-program.ts'

// KEEP: Worktree hooks would replace Claude Code's built-in worktree handling.
export const HOOK_HARNESSES = [
  'claude',
  'codex',
] as const
export type HookHarness = (typeof HOOK_HARNESSES)[number]
interface Registration {
  event: string
  matcher?: string
  only?: string[]
}

const REGISTRATIONS: Record<HookHarness, Registration[]> = {
  claude: [
    { event: 'SessionStart' },
    { event: 'UserPromptSubmit' },
    {
      event: 'PostToolUse',
      matcher: 'Bash',
      only: [
        'Bash(gh pr create *)',
        'Bash(gh-axi pr create *)',
      ],
    },
    { event: 'PostToolUseFailure' },
    {
      event: 'Notification',
      matcher: 'permission_prompt|agent_needs_input|elicitation_dialog|elicitation_url_dialog|idle_prompt',
    },
    { event: 'PostCompact' },
    { event: 'Stop' },
    { event: 'StopFailure' },
    { event: 'SessionEnd' },
    { event: 'PostModelSwitch' },
  ],
  codex: [
    { event: 'SessionStart' },
    { event: 'UserPromptSubmit' },
    {
      event: 'PostToolUse',
      matcher: 'Bash',
    },
    { event: 'PostCompact' },
    { event: 'Stop' },
    { event: 'Interrupt' },
    { event: 'SessionEnd' },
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

const CONFIG_FILES: Record<HookHarness, string> = {
  claude: 'settings.json',
  codex: 'hooks.json',
}

const INSTALLATION_FOLDER = join(
  import.meta.dirname,
  '..',
  '..',
)

function quote({ value }: { value: string }): string {
  return `'${value.replace(
    /'/g,
    '\'\\\'\'',
  )}'`
}

// Installs before the Rust program ran a shell script of the same name.
const OTHRYS_COMMAND = /\/othrys-hook(?:\.sh|\.exe)?(?:['"\s]|$)/

// How a command of this home starts, for the script and the program alike.
const homeCommand = () => quote({
  value: join(
    othrysHome(),
    'hooks',
    'othrys-hook',
  ),
}).slice(
  0,
  -1,
)

function isOthrys({
  handler,
  thisHome,
}: {
  handler: Handler
  thisHome: boolean
}): boolean {
  if (typeof handler.command !== 'string' || !OTHRYS_COMMAND.test(handler.command)) {
    return false
  }

  return !thisHome || handler.command.includes(homeCommand())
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

function installedCommand({ config }: { config: Config }): string | undefined {
  return Object.values(config.hooks ?? {})
    .flatMap(groups => Array.isArray(groups) ? groups : [])
    .flatMap(group => Array.isArray(group?.hooks) ? group.hooks : [])
    .filter(handler => isOthrys({
      handler,
      thisHome: true,
    }))
    .map(handler => handler.command as string)[0]
}

// The config with each event's first Othrys handler updated in place and any other Othrys
// handler taken out; Othrys entries still missing are appended. Removing takes them all out.
function merged({
  config,
  harness,
  remove,
  runtime,
  thisHome,
}: {
  config: Config
  harness: HookHarness
  remove: boolean
  runtime: string
  thisHome: boolean
}): Config {
  const matches = ({ handler }: { handler: Handler }) => isOthrys({
    handler,
    thisHome,
  })
  const wanted = new Map<string, Group & { hooks: Handler[] }>(
    remove
      ? []
      : REGISTRATIONS[harness].map(({
        event,
        matcher,
        only,
      }) => {
        const handler: Handler = {
          type: 'command',
          command: `${runtime}${quote({ value: hookProgramPath() })} ${harness} ${event}${event === 'SessionStart' ? ` ${quote({ value: INSTALLATION_FOLDER })}` : ''}`,
          timeout: TIMEOUT_SECONDS,
        }

        return [
          event,
          {
            ...(matcher ? { matcher } : {}),
            hooks: only ? only.map(rule => ({
              ...handler,
              if: rule,
            })) : [handler],
          },
        ]
      }),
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

        if (!want || group.matcher !== want.matcher) {
          return []
        }

        wanted.delete(event)

        return want.hooks.map(handler => ({
          ...h,
          ...handler,
        }))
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
    group,
  ] of wanted) {
    hooks[event] = [
      ...(hooks[event] ?? []),
      group,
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

export function setupHooks(
  {
    harness,
    folder = defaultLogin({ provider: harness }),
    opts,
    thisHome = false,
  }: {
    harness: HookHarness
    folder?: string
    opts: {
      remove: boolean
      preview: boolean
    }
    thisHome?: boolean
  },
): SetupResult {
  const path = join(
    folder,
    CONFIG_FILES[harness],
  )
  const config = readConfig({ path })
  const installed = thisHome ? installedCommand({ config }) : undefined
  const runtime = installed?.slice(
    0,
    installed.indexOf(homeCommand()),
  ) ?? (process.env.ELECTRON_RUN_AS_NODE === '1'
    ? `ELECTRON_RUN_AS_NODE=1 OTHRYS_NODE=${quote({ value: process.execPath })} `
    : '')
  const next = merged({
    config,
    harness,
    remove: opts.remove,
    runtime,
    thisHome,
  })
  const changed = JSON.stringify(next) !== JSON.stringify(config)

  if (!opts.preview && !opts.remove) {
    installHookProgram()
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

export interface HookLogin {
  harness: HookHarness
  folder: string
}

// The default login folder of each harness and every folder of an account in settings.json.
export function hookLogins(): HookLogin[] {
  const registered = Object.values(readSettingsFile().document.accounts ?? {}).flatMap(account => {
    const harness = HOOK_HARNESSES.find(name => name === account.provider)

    return harness ? [
      {
        harness,
        folder: loginFolder({ account }),
      },
    ] : []
  })
  const logins = [
    ...HOOK_HARNESSES.map(harness => ({
      harness,
      folder: resolve(defaultLogin({ provider: harness })),
    })),
    ...registered,
  ]
  const byFolder = new Map(logins.map(login => [
    `${login.harness}:${login.folder}`,
    login,
  ]))

  return [...byFolder.values()].filter(({ folder }) => existsSync(folder))
}

// The program is in place before any login folder names it, so a failed copy leaves the old hooks working.
export function refreshInstalledHooks() {
  for (const login of hookLogins()) {
    try {
      const config = readConfig({
        path: join(
          login.folder,
          CONFIG_FILES[login.harness],
        ),
      })

      if (installedCommand({ config })) {
        setupHooks({
          ...login,
          opts: {
            remove: false,
            preview: false,
          },
          thisHome: true,
        })
      }
    } catch (error) {
      log({
        level: 'warn',
        operation: 'hooks.refresh',
        error: String(error),
      })
    }
  }
}
