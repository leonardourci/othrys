import { existsSync, realpathSync } from 'node:fs'
import { basename, dirname, isAbsolute, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { othrysHome, within } from './paths.ts'

const MAX_SOCKET_BYTES = 100

export function localSocket({ path }: { path: string }): string {
  if (!isAbsolute(path)) {
    throw new Error('A local socket needs an absolute path inside the Othrys home')
  }

  const parent = realpathSync(dirname(path))
  const candidate = join(
    parent,
    basename(path),
  )
  const socket = existsSync(candidate) ? realpathSync(candidate) : candidate

  if (!within({
    root: othrysHome(),
    path: socket,
  }) || Buffer.byteLength(socket) > MAX_SOCKET_BYTES) {
    throw new Error('A local socket must fit inside the Othrys home and use at most 100 bytes')
  }

  return socket
}

export function socketUrl({ path }: { path: string }): string {
  return pathToFileURL(localSocket({ path })).href.replace(
    /^file:/,
    'unix:',
  )
}

export function programAddress({ value }: { value: unknown }): {
  url: string
  connection: {
    host: string
    port: number
  } | { path: string }
} {
  const url = new URL(String(value))

  if (url.protocol === 'unix:' && !url.host && !url.search && !url.hash) {
    const path = localSocket({
      path: fileURLToPath(url.href.replace(
        /^unix:/,
        'file:',
      )),
    })

    return {
      url: socketUrl({ path }),
      connection: { path },
    }
  }

  if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || url.username || url.password) {
    throw new Error('invalid program address')
  }

  return {
    url: url.origin,
    connection: {
      host: url.hostname,
      port: Number(url.port || 80),
    },
  }
}
