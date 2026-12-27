import { readFile, readdir, realpath, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, join } from 'node:path'
import { defaultLogin } from '#accounts/dispatch-config.ts'
import { othrysHome, within } from '#store/paths.ts'
import type { FolderEntry } from './folders.ts'

const PROJECT_LIMIT = 50
const USUAL_FOLDERS = [
  'projects',
  'code',
  'dev',
  'Developer',
  'src',
  'repos',
  'git',
  'work',
  'workspace',
]
// macOS asks the person the first time a program looks into each of these, so a first page leaves them alone.
// ponytail: a repository in ~/Documents is found only by its path; list it unread if people miss it.
const ASKS_FIRST = [
  'Desktop',
  'Documents',
  'Downloads',
  'Library',
]
const CODEX_PROJECT = /^\[projects\."(.+)"\]$/gm
const UNREADABLE = new Set([
  'ENOENT',
  'ENOTDIR',
  'EACCES',
  'EPERM',
])

async function readable<T>({
  read,
  otherwise,
}: {
  read(): Promise<T>
  otherwise: T
}): Promise<T> {
  try {
    return await read()
  } catch (error) {
    if (UNREADABLE.has((error as NodeJS.ErrnoException).code ?? '')) {
      return otherwise
    }

    throw error
  }
}

async function claudeFolders({ home }: { home: string }): Promise<string[]> {
  const text = await readable({
    read: () => readFile(
      join(
        process.env.CLAUDE_CONFIG_DIR || home,
        '.claude.json',
      ),
      'utf8',
    ),
    otherwise: '{}',
  })

  try {
    return Object.keys((JSON.parse(text) as { projects?: object }).projects ?? {})
  } catch {
    // Claude Code may be writing its file at this moment.
    return []
  }
}

async function codexFolders(): Promise<string[]> {
  const text = await readable({
    read: () => readFile(
      join(
        defaultLogin({ provider: 'codex' }),
        'config.toml',
      ),
      'utf8',
    ),
    otherwise: '',
  })

  return [...text.matchAll(CODEX_PROJECT)].map(([
    , path,
  ]) => path!)
}

async function foldersIn({ folder }: { folder: string }): Promise<string[]> {
  const entries = await readable({
    read: () => readdir(
      folder,
      { withFileTypes: true },
    ),
    otherwise: [],
  })

  return entries.filter(entry => entry.isDirectory() && !entry.name.startsWith('.'))
    .map(({ name }) => join(
      folder,
      name,
    ))
}

// The repositories a person works in: those Claude Code and Codex know, and those in the folders people keep them in, the last used first.
export async function knownProjects({
  home = homedir(),
}: { home?: string } = {}): Promise<FolderEntry[]> {
  const listed = await Promise.all([
    claudeFolders({ home }),
    codexFolders(),
    foldersIn({ folder: home }),
    ...USUAL_FOLDERS.map(name => foldersIn({
      folder: join(
        home,
        name,
      ),
    })),
  ])
  const leftAlone = [
    othrysHome(),
    ...ASKS_FIRST.map(name => join(
      home,
      name,
    )),
  ]
  const candidates = [...new Set(listed.flat())]
    .filter(path => path !== home && !leftAlone.some(root => within({
      root,
      path,
    })))
  const repositories = await Promise.all(candidates.map(path => readable({
    read: async () => {
      const git = await stat(join(
        path,
        '.git',
      ))

      return git.isDirectory() ? {
        path: await realpath(path),
        usedAt: git.mtimeMs,
      } : undefined
    },
    otherwise: undefined,
  })))
  const lastUsed = new Map(repositories.flatMap(found => found ? [
    [
      found.path,
      found.usedAt,
    ] as const,
  ] : []))

  return [...lastUsed].toSorted((
    [
      , left,
    ],
    [
      , right,
    ],
  ) => right - left)
    .slice(
      0,
      PROJECT_LIMIT,
    )
    .map(([path]) => ({
      name: basename(path),
      path,
      repository: true,
    }))
}
