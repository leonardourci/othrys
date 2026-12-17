import { mkdirSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { setImmediate as nextTurn } from 'node:timers/promises'
import { expect, test } from 'vitest'
import { titanDir } from '#core/home-migration.ts'
import { ingestSpool } from '#integrations/hooks/ingest.ts'
import { spoolDir } from '#store/storage.ts'
import { startOthrys } from './setup/othrys.ts'

const EVENTS = 50

test(
  'a backlog of hook events is applied in pieces, every event leaves the spool and the loop gets turns in between',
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

    let turns = 0
    let running = true
    const counting = (async () => {
      while (running) {
        await nextTurn()
        turns += 1
      }
    })()
    const result = await ingestSpool({ titanId: titan.id })
    running = false
    await counting

    expect(result.rejected).toBe(0)
    expect(result.ingested).toBeGreaterThan(0)
    expect(readdirSync(dir).filter(name => name.endsWith('.json'))).toEqual([])
    expect(turns).toBeGreaterThanOrEqual(2)
  },
)
