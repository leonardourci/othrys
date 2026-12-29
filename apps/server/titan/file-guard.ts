import type { ToolHook } from '#agents/provider.ts'
import { existsSync } from 'node:fs'
import { basename, join } from 'node:path'
import { readSettingsFile } from '#settings/file.ts'
import { NIGHT_RULES } from '#memory/files.ts'
import { BEFORE_TITANS_FILE } from '#memory/names.ts'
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
  'titans/*/*.md',
  'projects/*/memory.md',
  BEFORE_TITANS_FILE,
]
const MEMORY_NAMES = [
  'memory',
  NIGHT_RULES,
  basename(BEFORE_TITANS_FILE),
]
const TIMEOUT_SECONDS = 3

const fileRules = ({ files }: { files: string }) => FILE_TOOLS.map(tool => `${tool}(/${files})`)

function rulesForAllMemoryFiles(): string[] {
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
    ...MEMORY_NAMES.map(name => `Bash(*${name}*)`),
  ]
}

// Claude Code starts the program without a shell, which could read a damaged one as a script and stop the agent.
export function titanFileGuard({ titanId }: { titanId: string }): ToolHook[] {
  const { titans } = readSettingsFile().document
  const others = Object.entries(titans).filter(([id]) => id !== titanId)

  if (!others.length) {
    return []
  }

  const own = new Set(titans[titanId]?.folders)
  const folders = others.flatMap(([
    , { folders = [] },
  ]) => folders.filter(folder => !own.has(folder)).flatMap(folder => [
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
    ...rulesForAllMemoryFiles(),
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
