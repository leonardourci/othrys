// Runs for: apps/web/src/app, apps/web/src/chat, apps/web/src/shared
// Holds: The dots of a working agent stand still while the window is behind another one or not visible, also in a card opened meanwhile, and move again when it is back in front. What moves only once, such as a reply appearing, still runs to its end.
import { beforeAll, expect, test } from 'vitest'
import { endlessMotion, openTitan, placeWindow } from '../setup/browser/page.ts'
import { startOthrys, type Othrys } from '../setup/othrys.ts'

let othrys: Othrys
beforeAll(async () => {
  othrys = await startOthrys()
})

test(
  'the dots of a working agent move only while the window is in front and visible',
  async () => {
    const titan = await othrys.titan()
    await titan.startTask({ key: 'dots' })
    const task = await titan.task({ key: 'dots' })
    const held = othrys.claude.plan({
      titan: titan.id,
      match: ({ text }) => text.includes('Keep the dots moving'),
      hold: true,
      reply: 'The dots may rest',
    })

    try {
      await titan.owner({
        args: [
          'reply',
          task.id,
          '--text',
          'Keep the dots moving',
        ],
      })
      const page = await openTitan({
        port: othrys.port(),
        titanId: titan.id,
      })
      const card = page.locator(`[data-task="${task.id}"]`)
      const dots = card.locator('.working-dots')
      await dots.first().waitFor()
      const onTheBoard = await dots.count()
      expect(await endlessMotion({ page })).toEqual(['running'])

      await placeWindow({
        page,
        visible: false,
      })
      expect(await endlessMotion({ page })).toEqual(['paused'])

      await placeWindow({ page })
      expect(await endlessMotion({ page })).toEqual(['running'])

      await placeWindow({
        page,
        front: false,
      })
      expect(await endlessMotion({ page })).toEqual(['paused'])

      await card.locator('.card-open').click()
      await expect.poll(() => dots.count()).toBeGreaterThan(onTheBoard)
      expect(await endlessMotion({ page })).toEqual(['paused'])

      held.release()
      await card.getByText('The dots may rest').first()
        .waitFor()
      await expect.poll(() => page.evaluate(() => document.getAnimations().length)).toBe(0)
    } finally {
      held.release()
    }
  },
)
