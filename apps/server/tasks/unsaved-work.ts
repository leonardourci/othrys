import { existsSync, lstatSync } from 'node:fs'
import { join } from 'node:path'
import { commonDir, git } from '#projects/git.ts'

const IGNORED = '!! '
const UNTRACKED = '?? '
export const SUBMODULES_REASON = 'it has submodules'
export const UNREADABLE_REASON = 'git cannot read its checkout'

export const hasSubmodules = ({ path }: { path: string }) => existsSync(join(
  path,
  '.gitmodules',
))

export async function changesIn({ path }: { path: string }): Promise<{
  ignored: string[]
  untracked: string[]
  uncommitted: boolean
} | undefined> {
  const status = await git({
    cwd: path,
    args: [
      'status',
      '--porcelain',
      '-z',
      '--untracked-files=normal',
      '--ignored=matching',
    ],
    env: {
      GIT_OPTIONAL_LOCKS: '0',
      GIT_WORK_TREE: path,
    },
  })

  if (!status.ok) {
    return undefined
  }

  const entries = status.out.split('\0').filter(Boolean)
  const marked = ({ mark }: { mark: string }) => entries.filter(entry => entry.startsWith(mark))
    .map(entry => entry.slice(mark.length).replace(
      /\/$/,
      '',
    ))
  const ignored = marked({ mark: IGNORED })

  return {
    ignored,
    untracked: marked({ mark: UNTRACKED }),
    uncommitted: ignored.length < entries.length,
  }
}

export async function readableCheckout({ path }: { path: string }): Promise<string | undefined> {
  const head = await git({
    cwd: path,
    args: [
      'rev-parse',
      '--verify',
      'HEAD',
    ],
  })
  const status = await git({
    cwd: path,
    args: [
      'status',
      '--porcelain',
    ],
    env: {
      GIT_OPTIONAL_LOCKS: '0',
      GIT_WORK_TREE: path,
    },
  })

  if (!head.ok || !status.ok) {
    return UNREADABLE_REASON
  }

  if (hasSubmodules({ path })) {
    return SUBMODULES_REASON
  }

  const common = await commonDir({ cwd: path })

  if (!common) {
    return UNREADABLE_REASON
  }

  const standalone = lstatSync(join(
    path,
    '.git',
  )).isDirectory()

  if (standalone && existsSync(join(
    common,
    'objects/info/alternates',
  ))) {
    return 'its Git objects depend on another folder'
  }

  const trees = await git({
    cwd: path,
    args: [
      'worktree',
      'list',
      '--porcelain',
    ],
  })

  if (!trees.ok) {
    return UNREADABLE_REASON
  }

  if (trees.out.split('\n').filter(line => line.startsWith('worktree ')).length > 1 && standalone) {
    return 'other worktrees belong to it'
  }

  return undefined
}
