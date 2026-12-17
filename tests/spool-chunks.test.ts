import { mkdirSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { expect, test } from 'vitest'
import { titanDir } from '#core/home-migration.ts'
import { ingestSpool } from '#integrations/hooks/ingest.ts'
import { spoolDir } from '#store/storage.ts'
import { startOthrys } from './setup/othrys.ts'

const EVENTS = 50

test(
  'a backlog of hook events is all applied and leaves the spool, and the event loop gets a turn before the last one is applied',
  async () => {
    const app = await startOthrys()
    const titan = await app.titan()
    const dir = spoolDir({ dir: titanDir({ titanId: titan.id }) })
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

    let loopTurned = false
    setImmediate(() => {
      loopTurned = true
    })
    const result = await ingestSpool({ titanId: titan.id })

    expect(result.rejected).toBe(0)
    expect(result.ingested).toBe(EVENTS)
    expect(readdirSync(dir).filter(name => name.endsWith('.json'))).toEqual([])
    expect(loopTurned).toBe(true)
  },
)
