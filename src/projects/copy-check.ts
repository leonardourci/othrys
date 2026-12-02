import { COPY_TIMEOUT_MS, commonDir, git, onBranch } from './git.ts'
import type { TaskCopy } from './model.ts'
import { landedWork } from '#tasks/delivery/proof.ts'
import type { Card } from '#tasks/model.ts'
import { runProcess } from '#app/run-process.ts'
import { isFolder } from '#workers/folders.ts'
import { canonical, within } from '#store/paths.ts'
import { relative } from 'node:path'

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

const statusOutsideInnerWorktrees = ({
  path,
  inner,
}: {
  path: string
  inner: string[]
}) => {
  const root = canonical({ path }) ?? path

  return git({
    cwd: path,
    args: [
      'status',
      '--porcelain',
      '--untracked-files=normal',
      '--',
      '.',
      ...inner.filter(worktree => worktree !== root && within({
        root,
        path: worktree,
      })).map(worktree => `:(exclude,literal)${relative(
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
    checkedWorktrees,
  }
}

export async function removeCopy({
  copy,
  force,
  checkedWorktrees = [],
}: {
  copy: TaskCopy
  force: boolean
  checkedWorktrees?: CheckedWorktree[]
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

  if (!force && !await onBranch({ cwd: copy.path })) {
    return 'its commit is on no branch'
  }

  const inner = await innerWorktreesDeepestFirst({ path: copy.path })

  if (!inner) {
    return 'it is not a git worktree Othrys can remove'
  }

  const existingWorktrees = inner.filter(path => isFolder({ path }))

  for (const path of existingWorktrees) {
    const checked = checkedWorktrees.find(worktree => worktree.path === path)

    if (!checked) {
      return `the worktree ${path} appeared inside it after the landing check`
    }

    const head = await git({
      cwd: path,
      args: [
        'rev-parse',
        'HEAD',
      ],
    })

    if (!head.ok || head.out !== checked.head) {
      return `the worktree ${path} changed after the landing check`
    }
  }

  for (const path of [
    ...existingWorktrees,
    copy.path,
  ]) {
    const run = await runProcess({
      command: 'git',
      args: [
        `--git-dir=${common}`,
        'worktree',
        'remove',
        ...(force ? ['--force'] : []),
        path,
      ],
      timeout: COPY_TIMEOUT_MS,
    })

    if (run.status !== 0) {
      return `git could not remove ${path}: ${run.stderr.trim().slice(-300)}`
    }
  }

  return undefined
}
