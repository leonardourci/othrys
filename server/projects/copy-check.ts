import { COPY_TIMEOUT_MS, commonDir, git, onBranch } from './git.ts'
import type { TaskCopy } from './model.ts'
import { landedWork } from '#tasks/delivery/proof.ts'
import type { Card } from '#tasks/model.ts'
import { runProcess } from '#core/run-process.ts'
import { isFolder } from '#workers/folders.ts'
import { canonical, within } from '#store/paths.ts'
import { join, relative } from 'node:path'
import { randomUUID } from 'node:crypto'
import { existsSync, lstatSync, readdirSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { log } from '#core/diagnostics.ts'

const REMOVING_SUFFIX = '.removing'
const removing = new Set<string>()

type UnsafeCopy = {
  gone?: undefined
  clean: boolean
  landed: boolean
  reason: string
}

type CheckedWorktree = {
  path: string
  head: string
}

export type CopyCheck = {
  gone?: boolean
  clean: true
  landed: true
  head?: string
  checkedWorktrees?: CheckedWorktree[]
} | UnsafeCopy

export async function innerWorktreesDeepestFirst({
  path,
}: {
  path: string
}): Promise<string[] | undefined> {
  const root = canonical({ path }) ?? path
  const listed = await git({
    cwd: path,
    args: [
      'worktree',
      'list',
      '--porcelain',
      '-z',
    ],
  })

  if (!listed.ok) {
    return undefined
  }

  return listed.out.split('\0')
    .filter(field => field.startsWith('worktree '))
    .map(field => field.slice('worktree '.length))
    .map(path => canonical({ path }) ?? path)
    .filter(worktree => worktree !== root && within({
      root,
      path: worktree,
    }))
    .sort((
      left,
      right,
    ) => right.length - left.length)
}

const statusOutsideInnerWorktrees = async ({
  path,
  inner,
}: {
  path: string
  inner: string[]
}) => {
  const root = canonical({ path }) ?? path
  const descendants = inner.filter(worktree => worktree !== root && within({
    root,
    path: worktree,
  }))

  if (descendants.length) {
    const tracked = await git({
      cwd: path,
      args: [
        'status',
        '--porcelain',
        '--untracked-files=no',
      ],
    })

    if (!tracked.ok || tracked.out !== '') {
      return tracked
    }
  }

  return git({
    cwd: path,
    args: [
      'status',
      '--porcelain',
      '--untracked-files=normal',
      '--',
      '.',
      ...descendants.map(worktree => `:(exclude,literal)${relative(
        root,
        worktree,
      )}`),
    ],
  })
}

async function checkFolder({
  card,
  copy,
  inner,
}: {
  card: Card
  copy: TaskCopy
  inner: string[]
}): Promise<{
  clean: true
  landed: true
  head: string
} | UnsafeCopy> {
  const status = await statusOutsideInnerWorktrees({
    path: copy.path,
    inner,
  })
  const head = await git({
    cwd: copy.path,
    args: [
      'rev-parse',
      'HEAD',
    ],
  })

  if (!status.ok || !head.ok) {
    return {
      clean: false,
      landed: false,
      reason: 'it is not a git checkout Othrys can read',
    }
  }

  const {
    landed,
    refs,
    reason,
  } = await landedWork({
    card,
    copy,
    head: head.out,
  })
  const currentHead = await git({
    cwd: copy.path,
    args: [
      'rev-parse',
      'HEAD',
    ],
  })
  const currentStatus = await statusOutsideInnerWorktrees({
    path: copy.path,
    inner,
  })

  const changed = currentHead.out !== head.out || currentStatus.out !== status.out

  if (!currentHead.ok || !currentStatus.ok || changed) {
    return {
      clean: false,
      landed: false,
      reason: 'its work changed during the landing check; its copy was kept',
    }
  }

  const clean = status.out === ''

  if (clean && landed) {
    return {
      clean,
      landed,
      head: head.out,
    }
  }

  return {
    clean,
    landed,
    reason: !clean ? 'it has uncommitted changes'
      : reason ?? `its work has not landed on ${refs.join(' or ') || 'the default branch'}`,
  }
}

export async function checkCopy({
  card,
  copy,
}: {
  card: Card
  copy: TaskCopy
}): Promise<CopyCheck> {
  if (!isFolder({ path: copy.path })) {
    return {
      gone: true,
      clean: true,
      landed: true,
    }
  }

  const listed = await innerWorktreesDeepestFirst({ path: copy.path })

  if (!listed) {
    return {
      clean: false,
      landed: false,
      reason: 'it is not a git checkout Othrys can read',
    }
  }

  const inner = listed.filter(path => isFolder({ path }))
  const own = await checkFolder({
    card,
    copy,
    inner,
  })

  if ('reason' in own) {
    return own
  }

  const checkedWorktrees: CheckedWorktree[] = []

  for (const path of inner) {
    const checkout = await git({
      cwd: path,
      args: [
        'rev-parse',
        '--show-toplevel',
      ],
    })

    if (!checkout.ok || canonical({ path: checkout.out }) !== path) {
      return {
        clean: false,
        landed: false,
        reason: `the worktree ${path} inside it is not a git checkout Othrys can read`,
      }
    }

    const branch = (await git({
      cwd: path,
      args: [
        'branch',
        '--show-current',
      ],
    })).out
    const check = await checkFolder({
      card: {
        ...card,
        links: [],
      },
      copy: {
        ...copy,
        path,
        branch: branch || undefined,
      },
      inner,
    })

    if ('reason' in check) {
      return {
        ...check,
        reason: `the worktree ${path} inside it is not safe to remove: ${check.reason}`,
      }
    }

    checkedWorktrees.push({
      path,
      head: check.head,
    })
  }

  return {
    clean: true,
    landed: true,
    head: own.head,
    checkedWorktrees,
  }
}

export async function removeCopy({
  copy,
  force,
  checkedHead,
  checkedWorktrees = [],
  stillAvailable,
}: {
  copy: TaskCopy
  force: boolean
  checkedHead?: string
  checkedWorktrees?: CheckedWorktree[]
  stillAvailable?(): boolean
}): Promise<string | undefined> {
  const common = await commonDir({ cwd: copy.path })
  const gitDir = await git({
    cwd: copy.path,
    args: [
      'rev-parse',
      '--path-format=absolute',
      '--git-dir',
    ],
  })

  if (!common || !gitDir.ok || gitDir.out === common) {
    return 'it is not a git worktree Othrys can remove'
  }

  if (!force && checkedHead === undefined && !await onBranch({ cwd: copy.path })) {
    return 'its commit is on no branch'
  }

  const inner = await innerWorktreesDeepestFirst({ path: copy.path })

  if (!inner) {
    return 'it is not a git worktree Othrys can remove'
  }

  const existingWorktrees = inner.filter(path => isFolder({ path }))

  for (const path of existingWorktrees) {
    if (!checkedWorktrees.some(worktree => worktree.path === path)) {
      return `the worktree ${path} appeared inside it after the landing check`
    }
  }

  for (const path of [
    ...existingWorktrees,
    copy.path,
  ]) {
    const remaining = await innerWorktreesDeepestFirst({ path })

    if (!remaining || remaining.some(path => isFolder({ path }))) {
      return `the worktrees inside ${path} changed after the landing check`
    }

    const expectedHead = path === copy.path
      ? checkedHead
      : checkedWorktrees.find(tree => tree.path === path)?.head

    if (expectedHead !== undefined) {
      const head = await git({
        cwd: path,
        args: [
          'rev-parse',
          'HEAD',
        ],
      })

      if (!head.ok || head.out !== expectedHead) {
        return `the checkout at ${path} changed after the landing check`
      }
    }

    if (stillAvailable && !stillAvailable()) {
      return 'the copy is no longer available for removal'
    }

    const failure = await removeWorktree({
      common,
      path,
      aside: `${copy.path}.${randomUUID()}${REMOVING_SUFFIX}`,
      force,
    })

    if (failure) {
      return `git could not remove ${path}: ${failure}`
    }
  }

  return undefined
}

const worktreeCommand = ({
  common,
  args,
}: {
  common: string
  args: string[]
}) => runProcess({
  command: 'git',
  args: [
    `--git-dir=${common}`,
    'worktree',
    ...args,
  ],
  timeout: COPY_TIMEOUT_MS,
})

async function removeWorktree({
  common,
  path,
  aside,
  force,
}: {
  common: string
  path: string
  aside: string
  force: boolean
}): Promise<string | undefined> {
  removing.add(aside)

  try {
    const move = await worktreeCommand({
      common,
      args: [
        'move',
        path,
        aside,
      ],
    })
    const moved = move.status === 0

    if (!moved) {
      return move.stderr.trim().slice(-300) || 'git could not move the copy before removal'
    }

    const removal = await worktreeCommand({
      common,
      args: [
        'remove',
        ...(force ? ['--force'] : []),
        aside,
      ],
    })

    if (removal.status === 0) {
      return undefined
    }

    if (moved) {
      await worktreeCommand({
        common,
        args: [
          'move',
          aside,
          path,
        ],
      })
    }

    const reason = removal.stderr.trim().replaceAll(
      aside,
      path,
    )
      .slice(-300)

    return reason || 'git was stopped before it finished'
  } finally {
    removing.delete(aside)
  }
}

export async function finishRemovals({
  folder,
  active,
}: {
  folder: string
  active(): boolean
}): Promise<void> {
  const found = lstatSync(
    folder,
    { throwIfNoEntry: false },
  )

  if (!found?.isDirectory()) {
    return
  }

  const leftovers = readdirSync(
    folder,
    { withFileTypes: true },
  )
    .filter(entry => entry.isDirectory() && entry.name.endsWith(REMOVING_SUFFIX))
    .map(entry => join(
      folder,
      entry.name,
    ))

  for (const path of leftovers) {
    if (!active()) {
      return
    }

    if (removing.has(path)) {
      continue
    }

    removing.add(path)

    try {
      await finishRemoval({ path })
    } catch (error) {
      log({
        level: 'error',
        operation: 'finishing copy removal',
        file: path,
        error,
      })
    } finally {
      removing.delete(path)
    }
  }
}

async function finishRemoval({ path }: { path: string }): Promise<void> {
  // Git checks for unsaved work before it deletes anything, so a missing .git file means that check passed.
  const deletionStarted = !existsSync(join(
    path,
    '.git',
  ))

  if (deletionStarted) {
    await rm(
      path,
      {
        recursive: true,
        force: true,
      },
    )

    return
  }

  const status = await git({
    cwd: path,
    args: [
      'status',
      '--porcelain',
    ],
  })
  const common = await commonDir({ cwd: path })
  const onlyDeletions = status.out.split('\n').every(line => line === '' || /^ ?D /.test(line))

  if (!status.ok || !common || !onlyDeletions) {
    throw new Error(`${path} holds work Othrys did not check; it was kept`)
  }

  const removal = await worktreeCommand({
    common,
    args: [
      'remove',
      '--force',
      path,
    ],
  })

  if (removal.status !== 0) {
    throw new Error(removal.stderr.trim().slice(-300))
  }
}
