import { copyFileSync, existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { TitanError } from '#store/errors.ts'
import { tempFolderName } from '#tasks/temp-folder.ts'
import { shellWord } from '#accounts/login-command.ts'
import { git } from './git.ts'
import { DISCARDED_REFS, type TaskCopy } from './model.ts'

const DISCARD_REF_ATTEMPTS = 100
const SYNC_TO_DISK = [
  '-c',
  'core.fsync=all',
]

const DISCARD_COMMIT_IDENTITY = {
  GIT_AUTHOR_NAME: 'Othrys',
  GIT_AUTHOR_EMAIL: 'othrys@localhost',
  GIT_COMMITTER_NAME: 'Othrys',
  GIT_COMMITTER_EMAIL: 'othrys@localhost',
}

export interface SavedWork {
  ref?: string
  head: string
  stagedTree: string
  workingTree: string
  leftOut: string[]
}

type RunGit = ({
  args,
  env,
}: {
  args: string[]
  env?: Record<string, string>
}) => Promise<string>

function copyIndexWhenPresent({
  gitDirectory,
  index,
}: {
  gitDirectory: string
  index: string
}): void {
  const checkoutIndex = join(
    gitDirectory,
    'index',
  )

  if (existsSync(checkoutIndex)) {
    copyFileSync(
      checkoutIndex,
      index,
    )
  }
}

async function snapshot({
  run,
  index,
  task,
  leftOut,
}: {
  run: RunGit
  index: string
  task: string
  leftOut: string[]
}): Promise<Omit<SavedWork, 'ref'>> {
  const head = await run({
    args: [
      'rev-parse',
      '--verify',
      'HEAD^{commit}',
    ],
  })
  const gitDirectory = await run({
    args: [
      'rev-parse',
      '--absolute-git-dir',
    ],
  })

  copyIndexWhenPresent({
    gitDirectory,
    index,
  })

  const indexedPaths = await run({
    args: [
      'ls-files',
      '-t',
      '-z',
    ],
  })

  if (indexedPaths.split('\0').some(entry => entry.startsWith('S '))) {
    throw new TitanError({
      code: 'COPY_FAILED',
      message: `the copy of ${task} has paths marked skip-worktree; restore those paths before discarding the copy`,
    })
  }

  const stagedTree = await run({ args: ['write-tree'] })
  rmSync(
    index,
    { force: true },
  )
  await run({
    args: [
      '-c',
      'core.sparseCheckout=false',
      'read-tree',
      stagedTree,
    ],
  })
  await run({
    args: [
      'add',
      '--all',
      '--sparse',
      '--',
      '.',
      ...leftOut.map(name => `:(exclude,literal)${name}`),
    ],
  })
  const workingTree = await run({ args: ['write-tree'] })

  for (const tree of new Set([
    stagedTree,
    workingTree,
  ])) {
    const entries = await run({
      args: [
        'ls-tree',
        '-r',
        '-z',
        tree,
      ],
    })

    if (entries.split('\0').some(entry => entry.startsWith('160000 '))) {
      throw new TitanError({
        code: 'COPY_FAILED',
        message: `the copy of ${task} contains a nested repository whose work cannot be saved in the project's discard ref`,
      })
    }
  }

  return {
    head,
    stagedTree,
    workingTree,
    leftOut,
  }
}

async function withScratchIndex<T>({
  cwd,
  task,
  leftOut,
  use,
}: {
  cwd: string
  task: string
  leftOut: string[]
  use({
    run,
    takeSnapshot,
  }: {
    run: RunGit
    takeSnapshot(): Promise<Omit<SavedWork, 'ref'>>
  }): Promise<T>
}): Promise<T> {
  const scratch = mkdtempSync(join(
    tmpdir(),
    'othrys-discard-',
  ))
  const index = join(
    scratch,
    'index',
  )

  const run: RunGit = async ({
    args,
    env = {},
  }) => {
    const result = await git({
      cwd,
      args: [
        ...SYNC_TO_DISK,
        ...args,
      ],
      env: {
        GIT_INDEX_FILE: index,
        GIT_WORK_TREE: cwd,
        ...env,
      },
    })

    if (!result.ok) {
      throw new TitanError({
        message: `could not save the work of ${task} before discarding its copy: ${result.err}`,
        code: 'COPY_FAILED',
      })
    }

    return result.out
  }

  try {
    return await use({
      run,
      takeSnapshot: () => snapshot({
        run,
        index,
        task,
        leftOut,
      }),
    })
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

const sameWork = ({
  left,
  right,
}: {
  left: Omit<SavedWork, 'ref'>
  right: Omit<SavedWork, 'ref'>
}) => left.head === right.head
  && left.stagedTree === right.stagedTree
  && left.workingTree === right.workingTree

async function alreadySaved({
  cwd,
  ref,
  work,
}: {
  cwd: string
  ref: string
  work: Omit<SavedWork, 'ref'>
}): Promise<boolean> {
  const parents = await git({
    cwd,
    args: [
      'log',
      '-3',
      '--first-parent',
      '--format=%H %T',
      ref,
    ],
  })
  const history = parents.out.split('\n').map(line => {
    const space = line.indexOf(' ')

    return {
      commit: line.slice(
        0,
        space,
      ),
      tree: line.slice(space + 1),
    }
  })
  const holdsFiles = history[0]?.tree === work.workingTree
  const holdsCommits = history.some(({ commit }) => commit === work.head)
  const nothingElseStaged = work.stagedTree === work.workingTree
  const holdsStagedWork = nothingElseStaged || history.some(({ tree }) => tree === work.stagedTree)

  return parents.ok && holdsFiles && holdsCommits && holdsStagedWork
}

export async function saveDiscardedWork({
  task,
  copy,
  at,
  landedHead,
  leftOut,
}: {
  task: string
  copy: TaskCopy
  at: string
  leftOut: string[]
  landedHead?: string
}): Promise<SavedWork> {
  return withScratchIndex({
    cwd: copy.path,
    task,
    leftOut,
    use: async ({
      run,
      takeSnapshot,
    }) => {
      const saveTree = ({
        tree,
        parent,
        description,
      }: {
        tree: string
        parent: string
        description: string
      }) => run({
        args: [
          '-c',
          'commit.gpgSign=false',
          'commit-tree',
          tree,
          '-p',
          parent,
          '-m',
          `${description} of ${task}, discarded ${at}`,
        ],
        env: DISCARD_COMMIT_IDENTITY,
      })

      const work = await takeSnapshot()
      const {
        head,
        stagedTree,
        workingTree,
      } = work
      const headTree = await run({
        args: [
          'rev-parse',
          `${head}^{tree}`,
        ],
      })

      if (head === landedHead && stagedTree === headTree && workingTree === headTree) {
        return work
      }

      let commit = head

      if (stagedTree !== headTree && stagedTree !== workingTree) {
        commit = await saveTree({
          tree: stagedTree,
          parent: head,
          description: 'Staged work',
        })
      }

      if (workingTree !== (commit === head ? headTree : stagedTree)) {
        commit = await saveTree({
          tree: workingTree,
          parent: commit,
          description: 'Uncommitted work',
        })
      }

      for (let attempt = 1; attempt <= DISCARD_REF_ATTEMPTS; attempt++) {
        const ref = `${DISCARDED_REFS}${task}${attempt === 1 ? '' : `-${attempt}`}`
        const saved = await git({
          cwd: copy.path,
          args: [
            ...SYNC_TO_DISK,
            'update-ref',
            '--no-deref',
            ref,
            commit,
            '',
          ],
        })

        if (saved.ok) {
          return {
            ...work,
            ref,
          }
        }

        const taken = await git({
          cwd: copy.path,
          args: [
            'show-ref',
            '--verify',
            '--quiet',
            ref,
          ],
        })

        if (!taken.ok) {
          throw new TitanError({
            message: `could not save the work of ${task} under ${ref}: ${saved.err}`,
            code: 'COPY_FAILED',
          })
        }

        if (await alreadySaved({
          cwd: copy.path,
          ref,
          work,
        })) {
          return {
            ...work,
            ref,
          }
        }
      }

      throw new TitanError({
        code: 'COPY_FAILED',
        message: `could not allocate a discarded-work ref for ${task}`,
      })
    },
  })
}

export async function checkSavedWork({
  path,
  task,
  project,
  saved,
}: {
  path: string
  task: string
  project: string
  saved: SavedWork
}): Promise<string | undefined> {
  const now = await withScratchIndex({
    cwd: path,
    task,
    leftOut: saved.leftOut,
    use: ({ takeSnapshot }) => takeSnapshot(),
  })

  if (!sameWork({
    left: now,
    right: saved,
  })) {
    return 'it changed while its work was saved'
  }

  if (!saved.ref) {
    return undefined
  }

  const read = ({ args }: { args: string[] }) => git({
    cwd: project,
    args,
  })
  const tree = await read({
    args: [
      'rev-parse',
      `${saved.ref}^{tree}`,
    ],
  })
  const commits = await read({
    args: [
      'merge-base',
      '--is-ancestor',
      saved.head,
      saved.ref,
    ],
  })
  // KEEP: counting lines makes Git read every saved file, not only its name.
  const files = await read({
    args: [
      'diff-tree',
      '-r',
      '--numstat',
      '--no-ext-diff',
      '--no-textconv',
      saved.head,
      saved.ref,
    ],
  })
  const readBack = tree.ok && tree.out === saved.workingTree && commits.ok && files.ok

  return readBack ? undefined : `its saved work could not be read back from ${saved.ref}`
}

export async function lastSavedWork({
  project,
  task,
}: {
  project: string
  task: string
}): Promise<string | undefined> {
  const refs = await git({
    cwd: project,
    args: [
      'for-each-ref',
      '--sort=-version:refname',
      '--count=1',
      '--format=%(refname)',
      `${DISCARDED_REFS}${task}`,
      `${DISCARDED_REFS}${task}-*`,
    ],
  })

  return refs.out || undefined
}

export function savedWorkText({
  ref,
  task,
  project,
}: {
  ref: string
  task: string
  project: string
}): string {
  const folder = `${project}-saved-${tempFolderName({ task })}`
  const command = [
    'git',
    '-C',
    project,
    'worktree',
    'add',
    folder,
    ref,
  ].map(text => shellWord({ text })).join(' ')

  // KEEP: the page shows a task's title for its id, except in code marks.
  return `its last saved work comes back in a folder of its own with \`${command}\``
}
