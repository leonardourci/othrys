import { beforeAll, test } from 'vitest'
import { loadTitan } from '#core/store.ts'
import { startOthrys, until, type Othrys } from '../setup/othrys.ts'
import { workerLine } from '../setup/worker-log.ts'
import { openTitan } from './page.ts'

let app: Othrys
beforeAll(async () => {
  const clock = new Date('2026-01-05T10:00:00Z').getTime()
  app = await startOthrys({stallNow: () => clock})
})

test(
  'an update missed twice is visible on its card until Titan processes it',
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
    const note = await until({
      what:'the result to be missed twice',
      check:()=>(loadTitan({titanId:titan.id}).state.contextNotes??[])
        .find(note=>note.task===task.id && (note.deliveries??0)===2),
    })
    const badge=card.locator('.activity-text').filter({hasText:'Titan missed an update'})
    await badge.waitFor()
    await card.locator('.card-open').click()
    await card.getByText(/The synthetic export result needs handling/).waitFor()
    await titan.owner({
      args:[
        'titan',
        'processed',
        note.id,
      ],
    })
    await badge.waitFor({state:'hidden'})
    await card.getByText(/Export review/).waitFor()
  },
)
