import { watch, watchFile, unwatchFile, statSync, readdirSync, type FSWatcher } from 'node:fs'
import { basename, join, resolve } from 'node:path'
import { background } from './background.ts'
import { log } from './diagnostics.ts'

// Native watchers share the daemon's descriptors with agent pipes and open requests.
const NATIVE_LIMIT = 64
const native = new Set<FSWatcher>()
type Changed = ({ filename }: { filename?: string }) => unknown
type SharedWatch = {
  users: Map<symbol, Changed>
  close(): void
}
const shared = new Map<string, SharedWatch & {
  poll(): void
  notify(): void
}>()
const polls = new Map<string, SharedWatch>()

export interface PathWatch {
  close(): void
}

export function pollPath({
  path,
  changed,
  interval,
}: {
  path: string
  changed: Changed
  interval: number
}): PathWatch {
  path = resolve(path)
  let record = polls.get(path)

  if (!record) {
    const users = new Map<symbol, Changed>()

    const notify = () => {
      for (const [
        id,
        changed,
      ] of [...users]) {
        if (users.has(id)) {
          background({
            name: `stat watch ${path}`,
            run: () => users.has(id) ? changed({}) : undefined,
          })
        }
      }
    }

    watchFile(
      path,
      {
        interval,
        persistent: false,
      },
      notify,
    )
    record = {
      users,
      close: () => unwatchFile(
        path,
        notify,
      ),
    }
    polls.set(
      path,
      record,
    )
  }

  const id = Symbol()
  record.users.set(
    id,
    changed,
  )

  return {
    close() {
      if (!record.users.delete(id)) {
        return
      }

      if (record.users.size === 0) {
        record.close()
        polls.delete(path)
      }
    },
  }
}

function follow({
  path,
  interval,
  recursive,
  pollingOnly,
}: {
  path: string
  interval: number
  recursive: boolean
  pollingOnly: boolean
}): SharedWatch & {
  poll(): void
  notify(): void
} {
  const users = new Map<symbol, Changed>()
  let closed = false
  let file: FSWatcher | undefined
  let polling: ReturnType<typeof setInterval> | undefined
  let previous: string | undefined
  let notificationFailed = false

  const notify = ({ filename }: { filename?: string } = {}) => {
    if (!closed) {
      for (const [
        id,
        changed,
      ] of [...users]) {
        if (users.has(id)) {
          background({
            name: `watch ${path}`,
            run: () => users.has(id) ? changed({ filename }) : undefined,
            retry: () => {
              notificationFailed = true
              poll()
            },
          })
        }
      }
    }
  }

  const release = () => {
    if (file) {
      native.delete(file)
      file.close()
      file = undefined
    }
  }

  const readStat = ({ target }: { target: string }) => {
    try {
      return statSync(target)
    } catch (error) {
      if ([
        'ENOENT',
        'ENOTDIR',
      ].includes((error as NodeJS.ErrnoException).code ?? '')) {
        return undefined
      }

      throw error
    }
  }

  const fingerprint = ({ stat }: { stat: ReturnType<typeof readStat> }): string => {
    if (!stat) {
      return ''
    }

    return `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`
  }

  const pollChanged = () => {
    if (closed) {
      return
    }

    const stat = readStat({ target: path })
    let current = fingerprint({ stat })

    if (stat?.isDirectory()) {
      try {
        current += readdirSync(
          path,
          {
            encoding: 'utf8',
            recursive,
          },
        ).sort()
          .map(filename => {
            const target = join(
              path,
              filename,
            )

            return `\n${filename}:${fingerprint({ stat: readStat({ target }) })}`
          })
          .join('')
      } catch (error) {
        if (![
          'ENOENT',
          'ENOTDIR',
        ].includes((error as NodeJS.ErrnoException).code ?? '')) {
          throw error
        }
      }
    }

    const changed = notificationFailed || current !== previous
    notificationFailed = false
    previous = current

    if (changed) {
      notify()
    }
  }

  const poll = () => {
    if (closed || polling) {
      return
    }

    polling = setInterval(
      () => background({
        name: `watch poll ${path}`,
        run: pollChanged,
      }),
      interval,
    )
    polling.unref()
    pollChanged()
  }

  background({
    name: `watch baseline ${path}`,
    run: pollChanged,
  })

  if (!pollingOnly && native.size < NATIVE_LIMIT) {
    try {
      file = watch(
        path,
        { recursive },
        (
          _event,
          filename,
        ) => notify({ filename: filename?.toString() }),
      )
      native.add(file)
      file.unref()
      file.on(
        'error',
        error => background({
          name: `watch fallback ${path}`,
          run: () => {
            log({
              level: 'warn',
              operation: 'watch',
              name: basename(path),
              error,
            })
            release()
            poll()
          },
        }),
      )
    } catch (error) {
      if (![
        'ENOENT',
        'ENOTDIR',
      ].includes((error as NodeJS.ErrnoException).code ?? '')) {
        log({
          level: 'warn',
          operation: 'watch',
          name: basename(path),
          error,
        })
      }
    }
  }

  if (!file) {
    background({
      name: `watch fallback ${path}`,
      run: poll,
    })
  }

  return {
    users,
    poll,
    notify,
    close() {
      closed = true
      release()
      clearInterval(polling)
    },
  }
}

export function watchPath({
  path,
  changed,
  interval = 500,
  poll = false,
  recursive = false,
  pollingOnly = false,
}: {
  path: string
  changed: Changed
  interval?: number
  poll?: boolean
  recursive?: boolean
  pollingOnly?: boolean
}): PathWatch & { reconcile(): void } {
  path = resolve(path)
  const key = JSON.stringify([
    path,
    recursive,
    pollingOnly ? interval : null,
  ])
  let record = shared.get(key)

  if (!record) {
    record = follow({
      path,
      interval,
      recursive,
      pollingOnly,
    })
    shared.set(
      key,
      record,
    )
  }

  if (poll) {
    background({
      name: `watch polling ${path}`,
      run: record.poll,
    })
  }

  const id = Symbol()
  record.users.set(
    id,
    changed,
  )

  return {
    reconcile: record.notify,
    close() {
      if (!record.users.delete(id)) {
        return
      }

      if (record.users.size === 0) {
        record.close()
        shared.delete(key)
      }
    },
  }
}
