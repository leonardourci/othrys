import { copyFileSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { TitanError } from '#store/errors.ts'
import { git } from './git.ts'
import type { TaskCopy } from './model.ts'

const DISCARDED_REFS = 'refs/othrys/discarded/'
const DISCARD_REF_ATTEMPTS = 100

const DISCARD_COMMIT_IDENTITY = {
  GIT_AUTHOR_NAME: 'Othrys',
  GIT_AUTHOR_EMAIL: 'othrys@localhost',
  GIT_COMMITTER_NAME: 'Othrys',
  GIT_COMMITTER_EMAIL: 'othrys@localhost',
}

export async function saveDiscardedWork({
  task,
  copy,
  at,
  landedHead,
}: {
  task: string
  copy: TaskCopy
  at: string
  landedHead?: string
}): Promise<{
  ref?: string
  head: string
}> {
  const scratch = mkdtempSync(join(
    tmpdir(),
    'othrys-discard-',
  ))

  const index = join(
    scratch,
    'index',
  )

  const run = async ({
    args,
    env = {},
  }: {
    args: string[]
    env?: Record<string, string>
  }) => {
    const result = await git({
      cwd: copy.path,
      args,
      env: {
        GIT_INDEX_FILE: index,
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

  try {
    const head = await run({
      args: [
        'rev-parse',
        '--verify',
        'HEAD^{commit}',
      ],
    })
    const headTree = await run({
      args: [
        'rev-parse',
        `${head}^{tree}`,
      ],
    })
    const gitDirectory = await run({
      args: [
        'rev-parse',
        '--absolute-git-dir',
      ],
    })

    const snapshot = async () => {
      copyFileSync(
        join(
          gitDirectory,
          'index',
        ),
        index,
      )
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
      rmSync(index)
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
        stagedTree,
        workingTree,
      }
    }

    const {
      stagedTree,
      workingTree,
    } = await snapshot()

    if (head === landedHead && stagedTree === headTree && workingTree === headTree) {
      return { head }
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
          'update-ref',
          '--no-deref',
          ref,
          commit,
          '',
        ],
      })

      if (saved.ok) {
        const current = await snapshot()

        if (current.stagedTree !== stagedTree || current.workingTree !== workingTree) {
          throw new TitanError({
            code: 'CONFLICT',
            message: `the copy of ${task} changed while saving its work to ${ref}; the copy was kept`,
          })
        }

        return {
          ref,
          head,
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
    }

    throw new TitanError({
      code: 'COPY_FAILED',
      message: `could not allocate a discarded-work ref for ${task}`,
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
