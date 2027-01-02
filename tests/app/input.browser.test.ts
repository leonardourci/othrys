// Runs for: apps/web/src/chat
// Holds: in Chromium and WebKit, at desktop and phone widths, the empty composer starts at one line and grows with typing. On touch screens, a long draft scrolls inside the expanded editor while Send remains in view, and the draft still scrolls after shrinking.
import type { Locator } from 'playwright-core'
import { beforeAll, beforeEach, expect, test } from 'vitest'
import { startOthrys, until, type Othrys } from '../setup/othrys.ts'
import { openTitan } from '../setup/browser/page.ts'

const WIDE = {
  width: 1440,
  height: 900,
}
const PHONE = {
  width: 390,
  height: 844,
}
const DEVICES = [
  {
    name: 'chromium wide with a mouse',
    engine: 'chromium',
    viewport: WIDE,
    touch: false,
  },
  {
    name: 'chromium phone on a touch screen',
    engine: 'chromium',
    viewport: PHONE,
    touch: true,
  },
  {
    name: 'webkit phone on a touch screen',
    engine: 'webkit',
    viewport: PHONE,
    touch: true,
  },
] as const

let othrys: Othrys

beforeAll(async () => {
  othrys = await startOthrys()
})

beforeEach(() => othrys.restart())

const height = ({ target }: { target: Locator }) =>
  target.evaluate(element => element.getBoundingClientRect().height)

const draftScrolls = ({ field }: { field: Locator }) => field.evaluate(element => {
  element.scrollTop = 0
  element.scrollTop = element.scrollHeight

  const overflow = getComputedStyle(element).overflowY

  return element.scrollTop > 0 && (overflow === 'auto' || overflow === 'scroll')
})

for (const device of DEVICES) {
  test(
    `${device.name}: the empty composer is one line, grows with its text and expands only on a touch screen`,
    async () => {
      const titan = await othrys.titan()
      const page = await openTitan({
        port: othrys.port(),
        titanId: titan.id,
        engine: device.engine,
        viewport: device.viewport,
        touch: device.touch,
      })
      const composer = page.locator(`[data-titan-workspace="${titan.id}"] .titan-chat .composer`)
      const field = composer.getByRole(
        'textbox',
        { name: 'Reply to Titan' },
      )
      await field.waitFor()
      const oneLine = await height({ target: field })
      const lineHeight = await field.evaluate(element =>
        parseFloat(getComputedStyle(element).lineHeight))

      expect(oneLine).toBeLessThan(lineHeight * 2)

      await field.click()
      await page.keyboard.type('one')
      await page.keyboard.press('Shift+Enter')
      await page.keyboard.type('two')
      await page.keyboard.press('Shift+Enter')
      await page.keyboard.type('three')
      await until({
        what: 'the composer to grow to three lines',
        check: async () => await height({ target: field }) > oneLine + lineHeight * 1.5,
      })

      const expand = composer.getByRole(
        'button',
        { name: 'Expand the composer' },
      )

      if (!device.touch) {
        await expect(expand.count()).resolves.toBe(0)

        return
      }

      await expand.tap()
      await until({
        what: 'the composer to fill most of the screen',
        check: async () => await height({ target: composer }) > device.viewport.height / 2,
      })
      const expandedHeight = await height({ target: field })
      await field.focus()

      for (let line = 0; line < 30; line += 1) {
        await page.keyboard.press('Shift+Enter')
        await page.keyboard.type(`line ${line}`)
      }

      expect(await height({ target: field })).toBeCloseTo(expandedHeight)
      expect(await draftScrolls({ field })).toBe(true)
      const send = composer.getByRole(
        'button',
        { name: 'Send reply' },
      )
      expect(await send.evaluate(element => {
        const bounds = element.getBoundingClientRect()

        return bounds.height > 0 && bounds.top >= 0 && bounds.bottom <= innerHeight
      })).toBe(true)
      await composer.getByRole(
        'button',
        { name: 'Shrink the composer' },
      ).tap()
      await until({
        what: 'the composer to shrink back',
        check: async () => await height({ target: composer }) < device.viewport.height / 2,
      })
      expect(await draftScrolls({ field })).toBe(true)
    },
  )
}
