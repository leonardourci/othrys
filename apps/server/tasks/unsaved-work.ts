import { existsSync, lstatSync } from 'node:fs'
import { join } from 'node:path'
import { git } from '#projects/git.ts'

const IGNORED = '!! '
const NETWORK_REMOTE = /^(?:https?|ssh|git):\/\/|^[^/:]+@[^/:]+:/

async function cloneReason({ path }: { path: string }): Promise<string | undefined> {
  const read = ({ args }: { args: string[] }) => git({
    cwd: path,
    args,
  })
  const remotes = await read({
    args: [
      'config',
      '--get-regexp',
      '^remote\\..*\\.url$',
    ],
  })
  const urls = remotes.out.split('\n').filter(Boolean)
    .map(line => line.slice(line.indexOf(' ') + 1))

  if (!urls.length || !urls.every(url => NETWORK_REMOTE.test(url))) {
    return 'it has no remote outside this computer'
  }

  const worktrees = await read({
    args: [
      'worktree',
      'list',
      '--porcelain',
    ],
  })
  const stashes = await read({
    args: [
      'stash',
      'list',
    ],
  })
  const unpushed = await read({
    args: [
      'log',
      '-1',
      '--format=%H',
      '--branches',
      '--tags',
      'HEAD',
      '--not',
      '--remotes',
    ],
  })

  if (!worktrees.ok || !stashes.ok || !unpushed.ok) {
    return 'git cannot read it'
  }

  if (worktrees.out.split('\n').filter(line => line.startsWith('worktree ')).length > 1) {
    return 'other worktrees belong to it'
  }

  if (stashes.out) {
    return 'it has stashed work'
  }

  return unpushed.out ? 'it has commits no remote branch has' : undefined
}

async function worktreeReason({ path }: { path: string }): Promise<string | undefined> {
  const branches = await git({
    cwd: path,
    args: [
      'for-each-ref',
      '--count=1',
      '--contains',
      'HEAD',
      'refs/heads',
      'refs/remotes',
    ],
  })

  if (!branches.ok) {
    return 'git cannot read it'
  }

  return branches.out ? undefined : 'its commit is on no branch'
}

// Says what a checkout holds that exists nowhere else, or nothing when it can be made again.
export async function unsavedWork({
  path,
  mayGo,
}: {
  path: string
  mayGo({ path }: { path: string }): Promise<boolean>
}): Promise<string | undefined> {
  if (existsSync(join(
    path,
    '.gitmodules',
  ))) {
    return 'it has submodules'
  }

  const status = await git({
    cwd: path,
    args: [
      'status',
      '--porcelain',
      '-z',
      '--untracked-files=normal',
      '--ignored=matching',
    ],
    env: { GIT_OPTIONAL_LOCKS: '0' },
  })

  if (!status.ok) {
    return 'git cannot read it'
  }

  const entries = status.out.split('\0').filter(Boolean)

  if (entries.some(entry => !entry.startsWith(IGNORED))) {
    return 'it has uncommitted changes'
  }

  for (const entry of entries) {
    const name = entry.slice(IGNORED.length).replace(
      /\/$/,
      '',
    )

    if (!await mayGo({
      path: join(
        path,
        name,
      ),
    })) {
      return `git ignores ${name}, which only exists here`
    }
  }

  const clone = lstatSync(join(
    path,
    '.git',
  )).isDirectory()

  return clone ? cloneReason({ path }) : worktreeReason({ path })
}
