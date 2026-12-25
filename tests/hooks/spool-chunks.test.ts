// Runs for: apps/server/agents, apps/server/hooks, apps/server/setup/integrations-cli.ts, apps/server/store
import { mkdirSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { beforeAll, expect, test } from 'vitest'
import { titanDir } from '#store/home-migration.ts'
import { ingestSpool } from '#hooks/ingest.ts'
import { spoolDir } from '#store/storage.ts'
import { startOthrys, type Othrys } from '../setup/othrys.ts'

const EVENTS = 50

let othrys: Othrys

beforeAll(async () => {
  othrys = await startOthrys()
})

const spoolHookEvents = ({ dir }: { dir: string }) => {
  mkdirSync(
    dir,
    { recursive: true },
  )

  for (let at = 0; at < EVENTS; at += 1) {
    const id = randomUUID()
    writeFileSync(
      join(
        dir,
        `${Date.now()}-${at}-${id}.json`,
      ),
      JSON.stringify({
        v: 1,
        id,
        at: new Date(Date.now() + at).toISOString(),
        harness: 'claude',
        event: 'UserPromptSubmit',
        payload: {
          session_id: `spool-session-${at % 5}`,
          cwd: `/tmp/spool-chunks/${at % 5}`,
          hook_event_name: 'UserPromptSubmit',
          prompt: 'hello',
        },
      }),
    )
  }
}

const letStartupDrainBegin = () => new Promise<void>(resolve => setImmediate(resolve))

test(
  'a backlog of hook events is all applied and leaves the spool, and the event loop gets a turn before the last one is applied',
  async () => {
    const titan = await othrys.titan()
    const dir = spoolDir({ dir: titanDir({ titanId: titan.id }) })
    spoolHookEvents({ dir })

    let loopTurned = false
    setImmediate(() => {
      loopTurned = true
    })
    const result = await ingestSpool({ titanId: titan.id })

    expect(result.rejected).toBe(0)
    expect(result.ingested).toBeGreaterThan(0)
    expect(readdirSync(dir)).toEqual([])
    expect(loopTurned).toBe(true)
  },
)

test(
  'a drain stops after the hook events spooled when it started and leaves later ones to the next drain',
  async () => {
    const titan = await othrys.titan()
    await letStartupDrainBegin()
    const dir = spoolDir({ dir: titanDir({ titanId: titan.id }) })
    spoolHookEvents({ dir })
    const drain = ingestSpool({ titanId: titan.id })
    spoolHookEvents({ dir })
    const drained = await drain

    expect(drained.ingested + drained.rejected).toBeLessThan(2 * EVENTS)

    await ingestSpool({ titanId: titan.id })

    expect(readdirSync(dir)).toEqual([])
  },
)

test(
  'a drain whose Titan has closed stops after the transaction it is in and leaves the rest spooled',
  async () => {
    const titan = await othrys.titan()
    await letStartupDrainBegin()
    const dir = spoolDir({ dir: titanDir({ titanId: titan.id }) })
    spoolHookEvents({ dir })
    const drained = await ingestSpool({
      titanId: titan.id,
      active: () => false,
    })

    expect(drained.ingested + drained.rejected).toBeLessThan(EVENTS)
    expect(readdirSync(dir).length).toBeGreaterThan(0)
  },
)
