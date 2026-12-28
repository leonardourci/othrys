import { background } from '#app/background.ts'
import { watchPath } from '#store/watch.ts'
import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { othrysHome } from '#store/paths.ts'
import { isNightMemory } from '#hypnos/paths.ts'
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

function memoryFolders({ root }: { root: string }): string[] {
  try {
    return readdirSync(
      root,
      { withFileTypes: true },
    ).filter(entry => entry.isDirectory())
      .map(entry => join(
        root,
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
  let files = memoryFiles({ includeNight: true })
  let settling: ReturnType<typeof setTimeout> | undefined

  const refresh = () => {
    const next = memoryFiles({ includeNight: true })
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

  const roots = [
    'projects',
    'titans',
  ].map(kind => join(
    othrysHome(),
    kind,
  ))
  const folders = new Map<string, ReturnType<typeof watchPath>>()

  const watchFolders = () => {
    const paths = new Set(roots.flatMap(root => memoryFolders({ root })))

    for (const [
      path,
      watcher,
    ] of folders) {
      if (!paths.has(path)) {
        watcher.close()
        folders.delete(path)
      }
    }

    for (const path of paths) {
      if (!folders.has(path)) {
        folders.set(
          path,
          watchPath({
            path,
            interval,
            changed: ({ filename }) => {
              if (!filename || filename === 'memory.md') {
                settle()
              }
            },
          }),
        )
      }
    }

    settle()
  }

  const watchers = [
    watchPath({
      path: memoryDir(),
      changed: settle,
      interval,
      recursive: true,
    }),
    ...roots.map(path => watchPath({
      path,
      changed: watchFolders,
      interval,
    })),
  ]
  watchFolders()

  return {
    files: () => files.filter(({ file }) => !isNightMemory({ file })),
    refresh,
    close() {
      clearTimeout(settling)

      for (const watcher of watchers) {
        watcher.close()
      }

      for (const watcher of folders.values()) {
        watcher.close()
      }
    },
  }
}
