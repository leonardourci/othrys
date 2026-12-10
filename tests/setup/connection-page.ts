import { vi } from 'vitest'
import { WebSocket } from 'ws'
import type { ServerMessage } from '#core/server-transport.ts'
import { titanIdentity, localToken } from '#core/server-state.ts'
import { createTitanConnection } from '#web-app/connection-store.ts'

type PageSocket = {
  socket: WebSocket
  url: URL
  frames: ServerMessage[]
}

export function connectPage({
  port,
  primary,
}: {
  port: number
  primary: string
}) {
  const sockets: PageSocket[] = []
  let failHandshake = false

  class ClientSocket extends WebSocket {
    constructor({ href }: URL) {
      super(href)

      if (failHandshake) {
        this.terminate()
      }

      const frames: ServerMessage[] = []
      this.on(
        'message',
        text => frames.push(JSON.parse(String(text))),
      )
      sockets.push({
        socket: this,
        url: new URL(href),
        frames,
      })
    }
  }

  const events = new EventTarget()
  const metadata = new Map(Object.entries({
    'meta[name=othrys-installation]': titanIdentity({ titanId: '' }),
    'meta[name=othrys-titan]': primary,
    'meta[name=othrys-token]': localToken(),
  }).map(([
    selector,
    content,
  ]) => [
    selector,
    {
      content,
      setAttribute: () => {},
    },
  ]))
  const document = Object.assign(
    new EventTarget(),
    {
      visibilityState: 'visible',
      querySelector: metadata.get.bind(metadata),
    },
  )
  vi.stubGlobal(
    'document',
    document,
  )
  vi.stubGlobal(
    'window',
    events,
  )
  vi.stubGlobal(
    'addEventListener',
    events.addEventListener.bind(events),
  )
  vi.stubGlobal(
    'removeEventListener',
    events.removeEventListener.bind(events),
  )
  vi.stubGlobal(
    'dispatchEvent',
    events.dispatchEvent.bind(events),
  )
  const storage = new Map<string, string>()
  /* eslint-disable othrys/object-params -- The Storage interface owns these signatures. */
  vi.stubGlobal(
    'localStorage',
    {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (
        key: string,
        value: string,
      ) => storage.set(
        key,
        value,
      ),
      removeItem: (key: string) => storage.delete(key),
    },
  )
  /* eslint-enable othrys/object-params */
  // No screen is drawn here, so no frame ever comes.
  vi.stubGlobal(
    'requestAnimationFrame',
    () => 0,
  )
  vi.stubGlobal(
    'location',
    new URL(`http://127.0.0.1:${port}/titan/${primary}/`),
  )
  vi.stubGlobal(
    'WebSocket',
    ClientSocket,
  )
  const client = createTitanConnection()
  const stop = client.start()

  return {
    client,
    sockets,
    failNewConnections: () => {
      failHandshake = true
    },
    close: () => {
      stop()

      for (const { socket } of sockets) {
        socket.terminate()
      }

      vi.unstubAllGlobals()
    },
  }
}
