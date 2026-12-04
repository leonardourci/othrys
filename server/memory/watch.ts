import { background } from '#core/background.ts'
import { watchPath } from '#core/watch.ts'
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

  const watcher = watchPath({
    path: memoryDir(),
    changed: settle,
    interval,
    recursive: true,
  })

  return {
    files: () => files,
    refresh,
    close() {
      clearTimeout(settling)
      watcher.close()
    },
  }
}
