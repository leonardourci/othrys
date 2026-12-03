import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { TitanError } from '#store/errors.ts'
import { git } from './git.ts'
import type { TaskCopy } from './model.ts'

const DISCARDED_REFS = 'refs/othrys/discarded/'

// The throwaway commit records who made it, whatever identity the project's Git has.
const SAVER = {
  GIT_AUTHOR_NAME: 'Othrys',
  GIT_AUTHOR_EMAIL: 'othrys@localhost',
  GIT_COMMITTER_NAME: 'Othrys',
  GIT_COMMITTER_EMAIL: 'othrys@localhost',
}

// Saves a copy's work, uncommitted changes included, under refs/othrys/discarded/<task> before the copy is removed.
export async function saveDiscardedWork({
  task,
  copy,
  at,
}: {
  task: string
  copy: TaskCopy
  at: string
}): Promise<{
  ref: string
  head: string
  commit: string
}> {
  const scratch = mkdtempSync(join(
    tmpdir(),
    'othrys-discard-',
  ))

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
        GIT_INDEX_FILE: join(
          scratch,
          'index',
        ),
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
    const head = await run({
      args: [
        'rev-parse',
        '--verify',
        'HEAD^{commit}',
      ],
    })
    await run({
      args: [
        'read-tree',
        head,
      ],
    })
    await run({
      args: [
        'add',
        '--all',
      ],
    })
    const tree = await run({ args: ['write-tree'] })
    const unchanged = tree === await run({
      args: [
        'rev-parse',
        `${head}^{tree}`,
      ],
    })
    const commit = unchanged ? head : await run({
      args: [
        'commit-tree',
        tree,
        '-p',
        head,
        '-m',
        `Uncommitted work of ${task}, discarded ${at}`,
      ],
      env: SAVER,
    })

    for (let attempt = 1; ; attempt++) {
      const ref = `${DISCARDED_REFS}${task}${attempt === 1 ? '' : `-${attempt}`}`
      // The empty old value makes Git create the ref only when no earlier discard holds that name.
      const saved = await git({
        cwd: copy.path,
        args: [
          'update-ref',
          ref,
          commit,
          '',
        ],
      })

      if (saved.ok) {
        return {
          ref,
          head,
          commit,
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
