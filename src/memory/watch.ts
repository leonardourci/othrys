import { background } from '#app/background.ts'
import { watchPath } from '#app/watch.ts'
import { memoryDir, memoryFiles, type MemoryFile } from './files.ts'

// A save writes a staged file and renames it, and an agent's edit can touch a file several times; one listing follows the burst.
const MEMORY_SETTLE_MS = 100

type MemoryListener = ({ files }: { files: string[] }) => void

const listeners = new Set<MemoryListener>()

// Hears which memory files were added, changed or removed on disk, by the page or by an agent; returns the unsubscribe.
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
  const stamp = ({ entry }: { entry: MemoryFile }) => `${entry.bytes}:${entry.changed}`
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

// The server's view of <home>/memory: the current listing, kept fresh by a recursive watch that falls back to polling while the folder does not exist yet.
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
