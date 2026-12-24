import { existsSync } from 'node:fs'
import { basename, join } from 'node:path'
import { readSettingsFile } from '#settings/file.ts'
import { hookProgramPath } from '#setup/hook-program.ts'
import { expandHome } from '#store/paths.ts'
import { realFolder } from './folders.ts'

const FILE_TOOLS = [
  'Read',
  'Edit',
  'Write',
  'NotebookEdit',
]
const TIMEOUT_SECONDS = 3
const INSTALLATION_FOLDER = join(
  import.meta.dirname,
  '..',
  '..',
)

interface HookGroup {
  matcher: string
  hooks: {
    type: 'command'
    command: string
    args: string[]
    timeout: number
    if?: string
  }[]
}

// Claude Code starts the program without a shell, which could read a damaged one as a script and stop the agent.
export function polisHook({ polis }: { polis?: string }): HookGroup[] {
  const poleis = readSettingsFile().document.poleis ?? {}

  if (!polis || !poleis[polis]) {
    return []
  }

  const folders = Object.entries(poleis)
    .filter(([name]) => name !== polis)
    .flatMap(([
      , { folders },
    ]) => folders.flatMap(folder => [
      expandHome({ path: folder }),
      realFolder({ path: folder }),
    ]))
    .filter(folder => existsSync(folder))
  const command = {
    type: 'command' as const,
    command: hookProgramPath(),
    args: [
      'claude',
      'PreToolUse',
      INSTALLATION_FOLDER,
    ],
    timeout: TIMEOUT_SECONDS,
  }
  const rules = folders.flatMap(folder => [
    ...FILE_TOOLS.map(tool => `${tool}(/${folder}/**)`),
    // A space in the name can stand in a command as it is, in quotes or after a backslash.
    `Bash(*${basename(folder).replaceAll(
      /\s+/g,
      '*',
    )}*)`,
  ])

  return rules.length ? [
    {
      matcher: [
        ...FILE_TOOLS,
        'Bash',
      ].join('|'),
      hooks: [...new Set(rules)].map(rule => ({
        ...command,
        if: rule,
      })),
    },
    // A search names its folder in its own way or not at all, so no rule can tell it beforehand.
    {
      matcher: 'Grep|Glob',
      hooks: [command],
    },
  ] : []
}
