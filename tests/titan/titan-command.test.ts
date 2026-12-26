// Runs for: apps/server/chat, apps/server/messages, apps/server/titan, apps/web/src/titan
import { beforeAll, expect, test } from 'vitest'
import { loadTitan } from '#store/store.ts'
import { startOthrys, type Othrys } from '../setup/othrys.ts'

let app: Othrys
beforeAll(async () => {
  app = await startOthrys()
})

test(
  'Titan commands keep worker task targeting and notices',
  async () => {
    const caller = await app.titan()
    const { worker } = await caller.startTask({ key: 'alias-worker' })
    const mine = await caller.task({ key: 'alias-worker' })
    const asWorker = caller.as({ session: worker })
    const sent = await asWorker.run({
      args: [
        'titan',
        'send',
        '--task',
        mine.id,
        '--text',
        'Forward this update',
        '--action',
        'send',
      ],
    })
    expect(sent.notices ?? []).not.toContainEqual(expect.objectContaining({ reason: expect.stringContaining('outside the worker') }))
    expect(sent.notices ?? []).not.toContainEqual(expect.objectContaining({ reason: expect.stringContaining('changed another task') }))
    const target = await app.titan()
    const removed = await asWorker.run({
      args: [
        'titan',
        'remove',
        target.id,
      ],
    })
    expect(removed.removed).toBe(target.id)
    expect(removed.notices).toContainEqual(expect.objectContaining({ reason: expect.stringContaining('outside the worker') }))
    expect(loadTitan({ titanId: target.id }).state.config?.removed).toBe(true)
  },
)
