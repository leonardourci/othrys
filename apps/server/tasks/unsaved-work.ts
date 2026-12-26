import { existsSync, lstatSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { git } from '#projects/git.ts'

const IGNORED = '!! '
const UNTRACKED = '?? '
export const SUBMODULES_REASON = 'it has submodules'
const NETWORK_REMOTE = /^(?:https?|ssh|git):\/\/|^[^/:]+@[^/:]+:/

export const hasSubmodules = ({ path }: { path: string }) => existsSync(join(
  path,
  '.gitmodules',
))

async function remotesOf({ path }: { path: string }): Promise<string[]> {
  const remotes = await git({
    cwd: path,
    args: [
      'config',
      '--get-regexp',
      '^remote\\..*\\.url$',
    ],
  })

  return remotes.out.split('\n').filter(Boolean)
    .map(line => line.slice(line.indexOf(' ') + 1))
}

async function cloneReason({ path }: { path: string }): Promise<string | undefined> {
  const read = ({ args }: { args: string[] }) => git({
    cwd: path,
    args,
  })
  const urls = await remotesOf({ path })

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
    env: { GIT_OPTIONAL_LOCKS: '0' },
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

export async function unsavedWork({
  path,
  mayGo,
}: {
  path: string
  mayGo({ path }: { path: string }): Promise<boolean>
}): Promise<string | undefined> {
  if (hasSubmodules({ path })) {
    return SUBMODULES_REASON
  }

  const changes = await changesIn({ path })

  if (!changes) {
    return 'git cannot read it'
  }

  if (changes.uncommitted) {
    return 'it has uncommitted changes'
  }

  for (const name of changes.ignored) {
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

export async function missingOnRemote({ path }: { path: string }): Promise<string | undefined> {
  const tips = await git({
    cwd: path,
    args: [
      'log',
      '--no-walk',
      '--format=%H',
      '--branches',
      '--tags',
      'HEAD',
    ],
  })

  if (!tips.ok) {
    return 'git cannot read it'
  }

  const scratch = mkdtempSync(join(
    tmpdir(),
    'othrys-remote-',
  ))
  const read = ({ args }: { args: string[] }) => git({
    cwd: scratch,
    args,
  })

  try {
    await read({
      args: [
        'init',
        '-q',
        '--bare',
      ],
    })

    for (const [
      index,
      url,
    ] of (await remotesOf({ path })).entries()) {
      // KEEP: tree:0 fetches commits only, so asking costs little even for a branch full of pictures.
      const asked = await read({
        args: [
          'fetch',
          '-q',
          '--no-tags',
          '--filter=tree:0',
          url,
          `+refs/heads/*:refs/remotes/${index}/*`,
        ],
      })

      if (!asked.ok) {
        return 'its remote does not answer'
      }
    }

    const there = await read({
      args: [
        'rev-list',
        '--all',
      ],
    })
    const commits = new Set(there.out.split('\n'))
    const allThere = there.ok && tips.out.split('\n').every(tip => commits.has(tip))

    return allThere ? undefined : 'it has commits no branch on its remote has now'
  } finally {
    rmSync(
      scratch,
      {
        recursive: true,
        force: true,
      },
    )
  }
}
