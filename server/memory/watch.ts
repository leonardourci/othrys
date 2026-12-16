import { background } from '#core/background.ts'
import { watchPath } from '#core/watch.ts'
import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { othrysHome } from '#store/paths.ts'
import { memoryDir, memoryFiles, type MemoryFile } from './files.ts'

const MEMORY_SETTLE_MS = 100

type MemoryListener = ({ files }: { files: string[] }) => void

const listeners = new Set<MemoryListener>()

export function onMemoryChange({ changed }: { changed: MemoryListener }): () => void {
  listeners.add(changed)

  return () => {
    listeners.delete(changed)
  }
}

const changedFiles = ({
  before,
  after,
}: {
  before: MemoryFile[]
  after: MemoryFile[]
}) => {
  const stamp = ({ entry }: { entry: MemoryFile }) => `${entry.bytes}:${entry.changed}:${entry.revision}`
  const previous = new Map(before.map(entry => [
    entry.file,
    stamp({ entry }),
  ]))
  const current = new Map(after.map(entry => [
    entry.file,
    stamp({ entry }),
  ]))
  const names = new Set([
    ...previous.keys(),
    ...current.keys(),
  ])

  return [...names].filter(file => previous.get(file) !== current.get(file)).sort()
}

// KEEP: Recursive Titan watches would also follow every task and transcript.
function titanFolders(): string[] {
  const titans = join(
    othrysHome(),
    'titans',
  )

  try {
    return readdirSync(
      titans,
      { withFileTypes: true },
    ).filter(entry => entry.isDirectory())
      .map(entry => join(
        titans,
        entry.name,
      ))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw error
    }

    return []
  }
}

export function watchMemory({ interval }: { interval: number }) {
  let files = memoryFiles()
  let settling: ReturnType<typeof setTimeout> | undefined

  const refresh = () => {
    const next = memoryFiles()
    const touched = changedFiles({
      before: files,
      after: next,
    })

    if (!touched.length) {
      return
    }

    files = next

    for (const listener of [...listeners]) {
      background({
        name: 'memory change',
        run: () => listener({ files: touched }),
      })
    }
  }

  const settle = () => {
    clearTimeout(settling)
    settling = setTimeout(
      () => background({
        name: 'memory refresh',
        run: refresh,
      }),
      MEMORY_SETTLE_MS,
    )
    settling.unref()
  }

  const watchers = [
    watchPath({
      path: memoryDir(),
      changed: settle,
      interval,
      recursive: true,
    }),
    watchPath({
      path: join(
        othrysHome(),
        'projects',
      ),
      changed: settle,
      interval,
      recursive: true,
    }),
    watchPath({
      path: join(
        othrysHome(),
        'titans',
      ),
      changed: settle,
      interval,
    }),
    ...titanFolders().map(path => watchPath({
      path,
      changed: settle,
      interval,
    })),
  ]

  return {
    files: () => files,
    refresh,
    close() {
      clearTimeout(settling)

      for (const watcher of watchers) {
        watcher.close()
      }
    },
  }
}
