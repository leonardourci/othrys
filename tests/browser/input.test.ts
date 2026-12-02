import type { Locator } from 'playwright-core'
import { beforeAll, expect, test } from 'vitest'
import { startOthrys, until, type Othrys } from '../setup/othrys.ts'
import { openTitan } from './page.ts'

const WIDE = {
  width: 1440,
  height: 900,
}
const PHONE = {
  width: 390,
  height: 844,
}
const LAYOUTS = [
  {
    name: 'wide with a mouse',
    viewport: WIDE,
    touch: false,
  },
  {
    name: 'wide on a touch screen',
    viewport: WIDE,
    touch: true,
  },
  {
    name: 'phone width with a mouse',
    viewport: PHONE,
    touch: false,
  },
  {
    name: 'phone on a touch screen',
    viewport: PHONE,
    touch: true,
  },
]
const ENGINES = [
  'chromium',
  'webkit',
] as const

let othrys: Othrys

beforeAll(async () => {
  othrys = await startOthrys()
})

const height = ({ target }: { target: Locator }) =>
  target.evaluate(element => element.getBoundingClientRect().height)

for (const engine of ENGINES) {
  for (const layout of LAYOUTS) {
    test(
      `${engine} ${layout.name}: the empty composer is one line, grows with its text and expands only on a touch screen`,
      async () => {
        const titan = await othrys.titan()
        const page = await openTitan({
          port: othrys.port(),
          titanId: titan.id,
          engine,
          viewport: layout.viewport,
          touch: layout.touch,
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

        if (!layout.touch) {
          await expect(expand.count()).resolves.toBe(0)

          return
        }

        await expand.tap()
        await until({
          what: 'the composer to fill most of the screen',
          check: async () => await height({ target: composer }) > layout.viewport.height / 2,
        })
        await field.focus()

        for (let line = 0; line < 30; line += 1) {
          await page.keyboard.press('Shift+Enter')
          await page.keyboard.type(`line ${line}`)
        }

        await until({
          what: 'the expanded composer to scroll its text instead of growing past the screen',
          check: async () =>
            await field.evaluate(element => element.scrollHeight > element.clientHeight)
            && await height({ target: composer }) < layout.viewport.height,
        })
        await composer.getByRole(
          'button',
          { name: 'Shrink the composer' },
        ).tap()
        await until({
          what: 'the composer to shrink back',
          check: async () => await height({ target: composer }) < layout.viewport.height / 2,
        })
      },
    )
  }
}
