import { COPY_TIMEOUT_MS, commonDir, git, onBranch } from './git.ts'
import type { TaskCopy } from './model.ts'
import { landedWork } from '#tasks/delivery/proof.ts'
import type { Card } from '#tasks/model.ts'
import { runProcess } from '#core/run-process.ts'
import { isFolder } from '#workers/folders.ts'
import { canonical, within } from '#store/paths.ts'
import { join, relative } from 'node:path'
import { randomUUID } from 'node:crypto'
import { existsSync, lstatSync, readdirSync, renameSync, unlinkSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { log } from '#core/diagnostics.ts'

const LEFTOVER = /\.[0-9a-f-]{36}\.(?:checking|removing)$/
const inProgress = new Set<string>()

const isLink = ({ path }: { path: string }) => lstatSync(
  path,
  { throwIfNoEntry: false },
)?.isSymbolicLink() === true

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

type TakeOut = ({
  path,
  inside,
}: {
  path: string
  inside: string
}) => Promise<void>

export type CheckAside = ({ path }: { path: string }) => Promise<string | undefined>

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
  // KEEP: a removed copy can leave a link in its place, which old links to its files follow.
  if (!isFolder({ path: copy.path }) || isLink({ path: copy.path })) {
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
  checkAside,
  takeOut,
}: {
  copy: TaskCopy
  force: boolean
  checkedHead?: string
  checkedWorktrees?: CheckedWorktree[]
  stillAvailable?(): boolean
  checkAside?: CheckAside
  takeOut?: TakeOut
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
      copyPath: copy.path,
      force,
      checkAside: path === copy.path ? checkAside : undefined,
      takeOut: takeOut && (({ path: checking }) => takeOut({
        path: checking,
        inside: path === copy.path ? '' : relative(
          canonical({ path: copy.path }) ?? copy.path,
          path,
        ),
      })),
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

// Only a folder checked after it left its old path is named `.removing`, so that name alone allows the deletion.
async function removeWorktree({
  common,
  path,
  copyPath,
  force,
  checkAside,
  takeOut,
}: {
  common: string
  path: string
  copyPath: string
  force: boolean
  checkAside?: CheckAside
  takeOut?({ path }: { path: string }): Promise<void>
}): Promise<string | undefined> {
  const id = randomUUID()
  const checking = `${path}.${id}.checking`
  const leaving = `${copyPath}.${id}.removing`

  const rename = async ({
    from,
    to,
  }: {
    from: string
    to: string
  }) => {
    const move = await worktreeCommand({
      common,
      args: [
        'move',
        from,
        to,
      ],
    })

    return move.status === 0 ? undefined : move.stderr.trim().slice(-300) || 'git could not rename its folder'
  }

  inProgress.add(checking)
  inProgress.add(leaving)

  try {
    const refused = await rename({
      from: path,
      to: checking,
    })

    if (refused) {
      return refused
    }

    const reasonToStay = async () => {
      const status = force ? undefined : await git({
        cwd: checking,
        args: [
          'status',
          '--porcelain',
          '--ignore-submodules=none',
        ],
      })
      const uncommitted = status && (!status.ok || status.out !== '')

      return uncommitted ? 'it has uncommitted changes' : checkAside?.({ path: checking })
    }

    const moveBack = () => rename({
      from: checking,
      to: path,
    })
    let reason: string | undefined

    try {
      reason = await reasonToStay()

      if (!reason) {
        await takeOut?.({ path: checking })
      }
    } catch (error) {
      await moveBack()

      throw error
    }

    if (reason) {
      const stuck = await moveBack()

      return stuck ? `${reason} and is now at ${checking}: ${stuck}` : reason
    }

    const stuck = await rename({
      from: checking,
      to: leaving,
    })

    if (stuck) {
      return `it is now at ${checking}: ${stuck}`
    }

    const removal = await worktreeCommand({
      common,
      args: [
        'remove',
        '--force',
        leaving,
      ],
    })

    if (removal.status !== 0) {
      log({
        level: 'error',
        operation: 'deleting removed copy',
        file: leaving,
        error: new Error(removal.stderr.trim().slice(-300) || 'git was stopped before it finished'),
      })
    }

    return undefined
  } finally {
    inProgress.delete(checking)
    inProgress.delete(leaving)
  }
}

async function putBack({ path }: { path: string }): Promise<void> {
  const original = path.replace(
    LEFTOVER,
    '',
  )

  if (isLink({ path: original })) {
    unlinkSync(original)
  }

  if (existsSync(original)) {
    throw new Error(`${original} is taken; its copy stays at ${path}`)
  }

  renameSync(
    path,
    original,
  )
  const repaired = await git({
    cwd: original,
    args: [
      'worktree',
      'repair',
    ],
  })

  if (!repaired.ok) {
    throw new Error(`git could not take ${original} back: ${repaired.err}`)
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
    .filter(entry => entry.isDirectory() && LEFTOVER.test(entry.name))
    .map(entry => join(
      folder,
      entry.name,
    ))

  for (const path of leftovers) {
    if (!active()) {
      return
    }

    if (inProgress.has(path)) {
      continue
    }

    inProgress.add(path)

    try {
      if (path.endsWith('.checking')) {
        await putBack({ path })
      } else {
        await rm(
          path,
          {
            recursive: true,
            force: true,
          },
        )
      }
    } catch (error) {
      log({
        level: 'error',
        operation: 'finishing copy removal',
        file: path,
        error,
      })
    } finally {
      inProgress.delete(path)
    }
  }
}
