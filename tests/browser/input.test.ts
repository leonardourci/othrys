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

const box = ({ target }: { target: Locator }) => target.evaluate(element => {
  const {
    left,
    top,
    width,
    height,
  } = element.getBoundingClientRect()

  return {
    left,
    top,
    width,
    height,
  }
})

for (const engine of ENGINES) {
  for (const layout of LAYOUTS) {
    test(
      `${engine} ${layout.name}: the composer's expand button is there only on a touch screen`,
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

        if (layout.viewport === PHONE) {
          expect((await box({ target: field })).height).toBeGreaterThanOrEqual(96)
        }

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
          check: async () => (await box({ target: composer })).height > layout.viewport.height / 2,
        })
        await composer.getByRole(
          'button',
          { name: 'Shrink the composer' },
        ).tap()
        await until({
          what: 'the composer to shrink back',
          check: async () => (await box({ target: composer })).height < layout.viewport.height / 4,
        })
      },
    )
  }
}
