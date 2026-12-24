import { existsSync } from 'node:fs'
import { basename, join } from 'node:path'
import { readSettingsFile } from '#settings/file.ts'
import { hookProgramPath } from '#setup/hook-program.ts'
import { OTHRYS_ROOT } from '#store/installation.ts'
import { configuredHome, expandHome, othrysHome } from '#store/paths.ts'
import { realFolder } from './folders.ts'

const FILE_TOOLS = [
  'Read',
  'Edit',
  'Write',
  'NotebookEdit',
]
const MEMORY_FILES = [
  'memory/**',
  'titans/*/memory.md',
  'projects/*/memory.md',
]
const TIMEOUT_SECONDS = 3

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

const fileRules = ({ files }: { files: string }) => FILE_TOOLS.map(tool => `${tool}(/${files})`)

// These start the program for every memory file. It reads settings.json then, so a polis made later counts too.
function memoryRules(): string[] {
  const homes = [
    configuredHome(),
    othrysHome(),
  ]
  const files = homes.flatMap(home => MEMORY_FILES.map(file => join(
    home,
    file,
  )))

  return [
    ...files.flatMap(file => fileRules({ files: file })),
    'Bash(*memory*)',
  ]
}

// Claude Code starts the program without a shell, which could read a damaged one as a script and stop the agent.
export function polisHook({ polis }: { polis?: string }): HookGroup[] {
  const poleis = readSettingsFile().document.poleis ?? {}

  if (!polis || !poleis[polis]) {
    return []
  }

  const others = Object.entries(poleis).filter(([name]) => name !== polis)

  if (!others.length) {
    return []
  }

  const folders = others.flatMap(([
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
      OTHRYS_ROOT,
    ],
    timeout: TIMEOUT_SECONDS,
  }
  const folderRules = folders.flatMap(folder => [
    ...fileRules({ files: `${folder}/**` }),
    `Bash(*${basename(folder).replaceAll(
      /\s+/g,
      '*',
    )}*)`,
  ])
  const rules = new Set([
    ...folderRules,
    ...memoryRules(),
  ])

  return [
    {
      matcher: [
        ...FILE_TOOLS,
        'Bash',
      ].join('|'),
      hooks: [...rules].map(rule => ({
        ...command,
        if: rule,
      })),
    },
    // A search names its folder in its own way or not at all, so no rule can tell it beforehand.
    {
      matcher: 'Grep|Glob',
      hooks: [command],
    },
  ]
}
