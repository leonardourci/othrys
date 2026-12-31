import { existsSync } from 'node:fs'
import { join, relative } from 'node:path'
import { installBrings, installOf, type Install } from '#projects/install.ts'
import { cleanTask, type Cleaned } from './cleanup-folder.ts'
import { removedPackages, removingFrom, saveRemovedPackages, type RemovedPackages } from './idle-copy.ts'
import { NOT_IGNORED_REASON, type Leftover, type TaskFolder } from './leftovers.ts'

const comesBack = ({
  leftover,
  root,
  install,
}: {
  leftover: Leftover
  root: string
  install?: Install
}): boolean => {
  const {
    kind,
    path,
  } = leftover

  return (kind === 'packages' || kind === 'python environment') && installBrings({
    install,
    root,
    path,
    installs: kind,
  })
}

const holdsItsInstall = ({ leftover }: { leftover: Leftover }): boolean => {
  const {
    keep,
    save,
  } = leftover
  // KEEP: packages Git does not ignore are the repository's own files and no part of an install.
  const ownFiles = keep === NOT_IGNORED_REASON

  return !ownFiles && (keep !== undefined || save !== undefined)
}

function idleReasonToStay({
  leftover,
  leftovers,
  root,
  install,
}: {
  leftover: Leftover
  leftovers: Leftover[]
  root: string
  install?: Install
}): string | undefined {
  const {
    kind,
    save,
  } = leftover

  if (save) {
    return 'it holds results, or a card or document links to it'
  }

  if (kind === 'packages' || kind === 'python environment') {
    if (!comesBack({
      leftover,
      root,
      install,
    })) {
      return 'no install command puts it back'
    }

    // KEEP: pnpm takes an install whose main folder is there for complete, and leaves the smaller folders missing.
    const installStays = leftovers.some(other => other.kind === kind && comesBack({
      leftover: other,
      root,
      install,
    }) && holdsItsInstall({ leftover: other }))

    return installStays ? 'other packages of its install stay' : undefined
  }

  const madeAgain = kind === 'build' || kind === 'cache' || kind === 'cut-off cleanup'

  return madeAgain ? undefined : 'its task goes on'
}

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
      reasonToStay: ({
        leftover,
        leftovers,
      }) => idleReasonToStay({
        leftover,
        leftovers,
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
