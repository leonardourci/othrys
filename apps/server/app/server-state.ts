import { homedir } from 'node:os'
import { canonical } from '#store/paths.ts'
import { sqlite } from '#store/sqlite.ts'
import { ensureHomeFormat } from '#store/home-format.ts'
import { processStart } from '#store/process-identity.ts'

export { processStart } from '#store/process-identity.ts'
import { createHash, randomBytes } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { TitanError } from '#store/errors.ts'
import { titanDir } from '#store/home-migration.ts'
import { othrysHome, privateDir, writeDurably } from '#store/storage.ts'

// A fixed default keeps every Titan at one address, so an open tab finds a restarted server again.
export const DEFAULT_PORT = 4747
// A busy server can hold its event loop for seconds, and a message sent while it seems down never reaches it.
const HEALTH_TIMEOUT_MS = 60_000

export interface ServerInfo {
  pid: number
  port: number
  // The persisted URL is the root address. readServer returns a Titan's page URL.
  url: string
  // A Titan's hook socket; null when it could not be bound, and hooks then spool.
  socket: string | null
  service?: boolean
  serveArgs?: string[]
}

export const infoPath = () => join(
  othrysHome(),
  'server.json',
)
export const socketPath = ({ titanId }: { titanId: string }) => join(
  titanDir({ titanId }),
  'server.sock',
)

function savedInfo(): ServerInfo | undefined {
  try {
    return JSON.parse(readFileSync(
      infoPath(),
      'utf8',
    )) as ServerInfo
  } catch {
    return undefined
  }
}

// The running server and the Titans it serves. stopped: none is running, which a server.json left by a server
// that died (its pid or port since reused) also counts as; a dead pid is not asked at all.
// silent: its process is alive but /health did not answer, so what it is doing is unknown.
async function probeServer(): Promise<{
  info: ServerInfo
  titans: string[]
} | 'stopped' | 'silent'> {
  const info = savedInfo()

  if (!info) {
    return 'stopped'
  }

  try {
    // Inside the server, the Titans it runs are known without asking itself.
    if (info.pid === process.pid) {
      return {
        info,
        titans: [...hosts.keys()],
      }
    }

    process.kill(
      info.pid,
      0,
    )
  } catch {
    return 'stopped'
  }

  let res: Response

  try {
    res = await fetch(
      `http://127.0.0.1:${info.port}/health`,
      {
        headers: { connection: 'close' },
        signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS),
      },
    )
  } catch (error) {
    const refused = ((error as Error).cause as NodeJS.ErrnoException | undefined)?.code === 'ECONNREFUSED'

    return refused ? 'stopped' : 'silent'
  }

  try {
    const health = await res.json() as {
      titans?: unknown
      pid?: unknown
    }

    return health.pid === info.pid ? {
      info,
      titans: Array.isArray(health.titans) ? health.titans.map(String) : [],
    } : 'stopped'
  } catch {
    // Another program answers on the recorded port.
    return 'stopped'
  }
}

export async function readHomeServer(): Promise<ServerInfo | null> {
  const server = await probeServer()

  if (typeof server === 'string') {
    return null
  }

  const titanId = server.titans.includes('default') ? 'default' : server.titans[0]
  const path = titanId ? `/titan/${encodeURIComponent(titanId)}/` : '/'

  return {
    ...server.info,
    url: `http://127.0.0.1:${server.info.port}${path}`,
  }
}

// The server, with the address of this Titan on it, or null when none answers or it does not serve this Titan.
export async function readServer({ titanId }: { titanId: string }): Promise<ServerInfo | null> {
  const server = await probeServer()

  return typeof server !== 'string' && server.titans.includes(titanId) ? {
    ...server.info,
    url: `http://127.0.0.1:${server.info.port}/titan/${titanId}/`,
    socket: socketPath({ titanId }),
  } : null
}

// Created on first use, readable only by this user. The WebSocket handshake requires it.
export function localToken(): string {
  const path = join(
    othrysHome(),
    'token',
  )

  try {
    return readFileSync(
      path,
      'utf8',
    ).trim()
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw error
    }
  }

  mkdirSync(
    othrysHome(),
    { recursive: true },
  )

  try {
    writeFileSync(
      path,
      randomBytes(32).toString('hex'),
      {
        flag: 'wx',
        mode: 0o600,
      },
    )
  } catch (error) {
    // Another process created it first; use theirs.
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') {
      throw error
    }
  }

  return readFileSync(
    path,
    'utf8',
  ).trim()
}

export const titanRemoval = {
  close: undefined as undefined | (({ titanId }: { titanId: string }) => Promise<void>),
  replace: undefined as undefined | (({ polis }: { polis?: string }) => Promise<string>),
  finished: undefined as undefined | (({ titanId }: { titanId: string }) => void),
}

export const upgradeCheck = {
  ask: undefined as undefined | (() => { check: string }),
}

type Ask = ({ body }: { body: Record<string, unknown> }) => Promise<Record<string, unknown>>
const hosts = new Map<string, Ask>()

// The server offers each Titan it runs; a command it runs asks that Titan's agents through here.
export function offerHost({
  titanId,
  ask,
}: {
  titanId: string
  ask: Ask
}): () => void {
  hosts.set(
    titanId,
    ask,
  )

  return () => {
    if (hosts.get(titanId) === ask) {
      hosts.delete(titanId)
    }
  }
}

// Acts on an agent the server runs. Throws NOT_RUNNING when this process serves no such Titan, so nothing was sent.
export async function askHost({
  titanId,
  body,
}: {
  titanId: string
  body: Record<string, unknown>
}): Promise<Record<string, unknown>> {
  const ask = hosts.get(titanId)

  if (!ask) {
    throw new TitanError({
      message: `the Othrys server for Titan ${titanId} is not running`,
      code: 'NOT_RUNNING',
      help: ['Run `othrys serve`; it runs the agents Othrys starts'],
    })
  }

  return ask({ body })
}

export function writtenHomeNames(): string {
  const home = othrysHome()
  const owner = homedir()
  const names = home.startsWith(`${owner}/`) ? [
    home,
    `~${home.slice(owner.length)}`,
  ] : [home]

  return names.map(encodeURIComponent).join(' ')
}

export function titanIdentity({ titanId }: { titanId: string }): string {
  return createHash('sha256').update(localToken())
    .update(titanId)
    .digest('hex')
    .slice(
      0,
      24,
    )
}

let startup: {
  pid: number
  processStart: string
  revision: number
} | undefined
let lastStartupWrite = 0
const STARTUP_PULSE_MS = 1000
const startupPath = () => join(
  othrysHome(),
  'server.startup.json',
)

function reportStartup(): void {
  if (!startup || Date.now() - lastStartupWrite < STARTUP_PULSE_MS) {
    return
  }

  startup.revision++
  writeDurably({
    path: `${startupPath()}.tmp`,
    data: Buffer.from(JSON.stringify(startup)),
    flag: 'w',
  })
  renameSync(
    `${startupPath()}.tmp`,
    startupPath(),
  )
  lastStartupWrite = Date.now()
}

export async function startupRevision(): Promise<string | undefined> {
  try {
    const progress = JSON.parse(readFileSync(
      startupPath(),
      'utf8',
    )) as {
      pid: number
      processStart: string
      revision: number
    }
    const claim = JSON.parse(readFileSync(
      join(
        othrysHome(),
        'server.lock',
      ),
      'utf8',
    )) as {
      pid: number
      processStart: string
    }

    if (progress.pid === claim.pid && progress.processStart === claim.processStart
      && Number.isSafeInteger(progress.pid) && progress.pid > 0
      && await processStart({ pid: progress.pid }) === progress.processStart) {
      return `${progress.pid}:${progress.processStart}:${progress.revision}`
    }
  } catch (error) {
    if (!(error instanceof SyntaxError) && (error as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw error
    }
  }

  return undefined
}

// One server per Othrys home; a second start while the first is alive is refused.
export async function claimServer({
  prepare,
  supportedVersion,
}: {
  prepare?(): void
  supportedVersion?: number
} = {}): Promise<() => void> {
  ensureHomeFormat({ supportedVersion })
  const path = join(
    othrysHome(),
    'server.lock',
  )
  const started = await processStart({ pid: process.pid })

  if (!started) {
    throw new TitanError({
      message: 'could not identify the server process',
      code: 'SERVER_UNAVAILABLE',
    })
  }

  const owner = JSON.stringify({
    pid: process.pid,
    processStart: started,
  })
  await withStartupLock({
    claim: path,
    fn: async () => {
      let previous: {
        pid?: unknown
        processStart?: unknown
      } | null = null

      try {
        previous = JSON.parse(readFileSync(
          path,
          'utf8',
        ))
      } catch (error) {
        if (!(error instanceof SyntaxError) && (error as NodeJS.ErrnoException).code !== 'ENOENT') {
          throw error
        }
      }

      if (typeof previous?.pid === 'number' && Number.isInteger(previous.pid) && previous.pid > 0
      && typeof previous.processStart === 'string'
      && await processStart({ pid: previous.pid }) === previous.processStart) {
        const info = savedInfo()
        const isRunning = info?.pid === previous.pid

        throw new TitanError({
          message: 'an Othrys server is already running for this home',
          code: 'ALREADY_RUNNING',
          help: isRunning ? [`Open http://127.0.0.1:${info.port}/`] : [],
        })
      }

      writeFileSync(
        path,
        owner,
        { mode: 0o600 },
      )

      try {
        prepare?.()
      } catch (error) {
        rmSync(
          path,
          { force: true },
        )
        throw error
      }
    },
  })

  startup = {
    pid: process.pid,
    processStart: started,
    revision: 0,
  }
  lastStartupWrite = 0

  try {
    reportStartup()
  } catch (error) {
    startup = undefined
    rmSync(
      path,
      { force: true },
    )
    throw error
  }

  // A live owner cannot be replaced; releasing its claim does not write Titan state.
  const releaseClaim = () => {
    startup = undefined
    rmSync(
      startupPath(),
      { force: true },
    )

    if (readFileSync(
      path,
      'utf8',
    ) === owner) {
      rmSync(
        path,
        { force: true },
      )
    }
  }

  return releaseClaim
}

const startupClaims = new Map<string, Promise<void>>()

async function withStartupLock({
  claim,
  fn,
}: {
  claim: string
  fn(): void | Promise<void>
}) {
  const home = othrysHome()
  privateDir({ dir: home })
  const key = canonical({ path: home }) ?? home
  const previous = startupClaims.get(key)
  const done = Promise.withResolvers<void>()
  startupClaims.set(
    key,
    done.promise,
  )

  try {
    await previous
    const db = new (sqlite().DatabaseSync)(join(
      home,
      'server-startup.sqlite',
    ))

    try {
      db.exec('PRAGMA busy_timeout=5000')

      try {
        db.exec('BEGIN IMMEDIATE')
      } catch (error) {
        if ((error as { errcode?: number }).errcode !== 5) {
          throw error
        }

        let owner = 'another Othrys startup process'

        try {
          const saved = JSON.parse(readFileSync(
            claim,
            'utf8',
          )) as { pid?: unknown }

          if (typeof saved.pid === 'number' && Number.isInteger(saved.pid) && saved.pid > 0) {
            owner = `Othrys process ${saved.pid}`
          }
        } catch (readError) {
          if (!(readError instanceof SyntaxError) && (readError as NodeJS.ErrnoException).code !== 'ENOENT') {
            throw readError
          }
        }

        throw new TitanError({
          code: 'SERVER_STARTING',
          message: `${owner} is holding the server startup lock. Wait for it to finish, then try again.`,
          cause: error,
        })
      }

      await fn()
      db.exec('COMMIT')
    } finally {
      db.close()
    }
  } finally {
    done.resolve()

    if (startupClaims.get(key) === done.promise) {
      startupClaims.delete(key)
    }
  }
}
