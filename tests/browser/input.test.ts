import type { Locator, Page } from 'playwright-core'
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
const SYNTHETIC_POINTER_ID = 7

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

const paintedFrames = ({ page }: { page: Page }) => page.evaluate(() => new Promise(resolve => {
  requestAnimationFrame(() => requestAnimationFrame(resolve))
}))

const pressWith = ({
  page,
  pointerType,
  from,
  to,
}: {
  page: Page
  pointerType: 'touch' | 'pen'
  from: {
    x: number
    y: number
  }
  to: {
    x: number
    y: number
  }
}) => page.evaluate(
  ({
    pointerType,
    from,
    to,
    pointerId,
  }) => {
    const target = document.elementFromPoint(
      from.x,
      from.y,
    )

    if (!target) {
      throw new Error('Nothing under the pointer')
    }

    const send = ({
      type,
      x,
      y,
    }: {
      type: string
      x: number
      y: number
    }) => target.dispatchEvent(new PointerEvent(
      type,
      {
        pointerId,
        pointerType,
        isPrimary: true,
        button: type === 'pointermove' ? -1 : 0,
        buttons: 1,
        clientX: x,
        clientY: y,
        bubbles: true,
        cancelable: true,
        composed: true,
      },
    ))

    send({
      type: 'pointerdown',
      ...from,
    })

    for (let step = 1; step <= 12; step += 1) {
      send({
        type: 'pointermove',
        x: from.x + (to.x - from.x) * step / 12,
        y: from.y + (to.y - from.y) * step / 12,
      })
    }
  },
  {
    pointerType,
    from,
    to,
    pointerId: SYNTHETIC_POINTER_ID,
  },
)

const release = ({
  page,
  pointerType,
  eventType = 'pointerup',
}: {
  page: Page
  pointerType: 'touch' | 'pen'
  eventType?: 'pointerup' | 'pointercancel'
}) => page.evaluate(
  ({
    eventType,
    ...options
  }) => document.dispatchEvent(new PointerEvent(
    eventType,
    options,
  )),
  {
    eventType,
    pointerId: SYNTHETIC_POINTER_ID,
    pointerType,
    isPrimary: true,
    bubbles: true,
  },
)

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

    test(
      `${engine} ${layout.name}: a card drags with a mouse or a pen, never with a finger`,
      async () => {
        const titan = await othrys.titan()
        const folder = titan.folder({ name: 'tide' })
        await titan.owner({
          args: [
            'project',
            'add',
            folder,
          ],
        })

        for (const key of [
          'tide-first',
          'tide-second',
        ]) {
          await titan.owner({
            args: [
              'task',
              'create',
              '--no-start',
              '--key',
              key,
              '--title',
              key,
              '--project',
              folder,
            ],
          })
        }

        const page = await openTitan({
          port: othrys.port(),
          titanId: titan.id,
          engine,
          viewport: layout.viewport,
          touch: layout.touch,
        })

        if (layout.viewport === PHONE) {
          const header = page.locator('header[aria-label="Othrys navigation"]')
          const choose = ({ target }: { target: Locator }) =>
            layout.touch ? target.tap() : target.click()
          await choose({
            target: header.getByRole(
              'button',
              { name: 'Open navigation' },
            ),
          })
          await choose({
            target: page.getByRole(
              'dialog',
              { name: 'Navigation' },
            ).getByRole(
              'button',
              { name: /^tide/ },
            ),
          })
        }

        const column = page.locator(`[data-titan-workspace="${titan.id}"] [data-column="${folder}"]`)
        const titles = column.locator('[data-task] .card-open')
        await until({
          what: 'both cards on screen',
          check: async () => {
            const shown = await box({ target: column })
            const onScreen = shown.left >= 0 && shown.left + shown.width <= layout.viewport.width

            return await titles.count() === 2 && onScreen
          },
        })
        const first = await box({ target: titles.first() })
        const last = await box({ target: titles.last() })
        const from = {
          x: first.left + first.width / 2,
          y: first.top + first.height / 2,
        }
        const to = {
          x: last.left + last.width / 2,
          y: last.top + last.height * 2,
        }
        const dragging = page.locator('[data-dragging]')

        await pressWith({
          page,
          pointerType: 'touch',
          from,
          to,
        })
        await paintedFrames({ page })
        await expect(dragging.count()).resolves.toBe(0)
        await release({
          page,
          pointerType: 'touch',
        })

        await pressWith({
          page,
          pointerType: 'pen',
          from,
          to,
        })
        await until({
          what: 'the pen to pick the card up',
          check: async () => await dragging.count() === 1,
        })
        await release({
          page,
          pointerType: 'pen',
          eventType: 'pointercancel',
        })
        await dragging.waitFor({ state: 'detached' })

        await page.mouse.move(
          from.x,
          from.y,
        )
        await page.mouse.down()
        await page.mouse.move(
          to.x,
          to.y,
          { steps: 12 },
        )
        await until({
          what: 'the mouse to pick the card up',
          check: async () => await dragging.count() === 1,
        })
        await page.mouse.up()
      },
    )
  }
}
