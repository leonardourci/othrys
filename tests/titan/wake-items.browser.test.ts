// Runs for: apps/server/chat, apps/server/messages, apps/server/titan, apps/web/src/tasks
import { readFileSync } from 'node:fs'
import { beforeAll, expect, test } from 'vitest'
import { flushLogs } from '#diagnostics/diagnostics.ts'
import { logFiles } from '#diagnostics/log-files.ts'
import { loadTitan } from '#store/store.ts'
import { startOthrys, until, type Othrys } from '../setup/othrys.ts'
import { workerLine } from '../setup/worker-log.ts'
import { openTitan } from '../setup/browser/page.ts'

let app: Othrys
beforeAll(async () => {
  const clock = new Date('2026-01-05T10:00:00Z').getTime()
  app = await startOthrys({stallNow: () => clock})
})

test(
  'an update Titan missed twice leaves its card and the waiting number alone, and is written to the log',
  async () => {
    const titan = await app.titan()
    const main = await titan.chat({text:'Watch the synthetic export.'})
    await until({
      what:'the opening turn to finish',
      check:()=>main.answered===1,
    })
    await titan.startTask({key:'export'})
    const task = await titan.task({key:'export'})
    const page = await openTitan({
      port:app.port(),
      titanId:titan.id,
      reducedMotion:true,
    })
    const card = page.locator(`[data-task="${task.id}"]`)
    await card.waitFor({state:'visible'})
    await workerLine({
      titan,
      key:task.id,
      line:'reply: The synthetic export result needs handling',
    })
    await workerLine({
      titan,
      key:task.id,
      line:'waiting: Export review until 2099-01-01T21:00:00Z',
    })
    await until({
      what:'the result to be missed twice',
      check:()=>(loadTitan({titanId:titan.id}).state.contextNotes??[])
        .find(note=>note.task===task.id && (note.deliveries??0)===2),
    })
    await expect.poll(() => card.locator('.agent-activity').first()
      .textContent()).toBe('Waiting · Export review, Jan 1')
    expect(await page.locator('.waiting-count').count()).toBe(0)
    await flushLogs()
    const missed = logFiles().flatMap(file => readFileSync(
      file.path,
      'utf8',
    ).split('\n'))
      .filter(line => line.includes('titan.update-missed') && line.includes(task.id))
    expect(missed).toHaveLength(1)
  },
)
