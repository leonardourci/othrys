import { existsSync } from 'node:fs'
import { join, relative } from 'node:path'
import { installBrings, installOf, type Install } from '#projects/install.ts'
import { cleanTask, type Cleaned } from './cleanup-folder.ts'
import { removedPackages, removingFrom, saveRemovedPackages, type RemovedPackages } from './idle-copy.ts'
import type { Leftover, TaskFolder } from './leftovers.ts'

function idleReasonToStay({
  leftover,
  root,
  install,
}: {
  leftover: Leftover
  root: string
  install?: Install
}): string | undefined {
  const {
    kind,
    path,
    save,
  } = leftover

  if (save) {
    return 'it holds results, or a card or document links to it'
  }

  if (kind === 'packages' || kind === 'python environment') {
    const comesBack = installBrings({
      install,
      root,
      path,
      installs: kind,
    })

    return comesBack ? undefined : 'no install command puts it back'
  }

  const madeAgain = kind === 'build' || kind === 'cache' || kind === 'cut-off cleanup'

  return madeAgain ? undefined : 'its task goes on'
}

// Takes the packages and builds from the copy of a card that waits, and records each folder before it goes.
export async function cleanIdleCopy({
  card,
  copy,
  project,
  since,
  ...options
}: Omit<Parameters<typeof cleanTask>[0], 'idle'> & {
  copy: TaskFolder
  project: string
  since: string
}): Promise<Cleaned> {
  const root = copy.path
  const install = installOf({
    project,
    folder: root,
  })
  const before = removedPackages({ copy: root })
  const folders = new Set(before?.folders)
  const record = ({
    folders,
    idleSince,
  }: Pick<RemovedPackages, 'folders' | 'idleSince'>) => saveRemovedPackages({
    copy: root,
    removed: {
      project,
      folders,
      idleSince,
      note: before?.note,
    },
  })
  const result = await cleanTask({
    ...options,
    card,
    idle: {
      copy,
      reasonToStay: ({ leftover }) => idleReasonToStay({
        leftover,
        root,
        install,
      }),
      remove: ({
        leftover,
        run,
      }) => removingFrom({
        copy: root,
        run: async () => {
          if (options.due() && leftover.kind !== 'cut-off cleanup') {
            folders.add(relative(
              root,
              leftover.path,
            ))
            record({ folders: [...folders] })
          }

          return await run()
        },
      }),
    },
  })

  // KEEP: an agent that started meanwhile has read the record, and what it wrote there counts.
  if (options.due()) {
    record({
      folders: [...folders].filter(folder => !existsSync(join(
        root,
        folder,
      ))),
      idleSince: result.later ? undefined : since,
    })
  }

  return result
}
