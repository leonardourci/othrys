import { background } from '#app/background.ts'
import { pollPath, watchPath, type PathWatch } from '#store/watch.ts'
import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { othrysHome } from '#store/paths.ts'
import { memoryDir, memoryFiles, memoryPath, type MemoryFile } from './files.ts'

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
  let files = memoryFiles()
  let settling: ReturnType<typeof setTimeout> | undefined
  const polls = new Map<string, PathWatch>()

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
    pollKnownFiles()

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

  // KEEP: macOS restarts the folder watches of a process when one opens, and never reports what changed meanwhile.
  const pollKnownFiles = () => {
    const known = new Set(files.map(({ file }) => file))

    for (const [
      file,
      poll,
    ] of polls) {
      if (!known.has(file)) {
        poll.close()
        polls.delete(file)
      }
    }

    for (const file of known) {
      if (!polls.has(file)) {
        polls.set(
          file,
          pollPath({
            path: memoryPath({ file }),
            changed: settle,
            interval,
          }),
        )
      }
    }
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
  pollKnownFiles()

  return {
    files: () => files,
    refresh,
    close() {
      clearTimeout(settling)

      for (const watcher of watchers) {
        watcher.close()
      }

      for (const watcher of folders.values()) {
        watcher.close()
      }

      for (const poll of polls.values()) {
        poll.close()
      }
    },
  }
}
