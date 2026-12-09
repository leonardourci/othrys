import { beforeAll, expect, test } from 'vitest'
import { startOthrys, type Titan, type Othrys } from '../setup/othrys.ts'
import { nextFrames, openTitan } from './page.ts'

let othrys: Othrys
let titan: Titan
let parentTask: string

beforeAll(async () => {
  othrys = await startOthrys()
  titan = await othrys.titan()
  const page = await openTitan({
    port: othrys.port(),
    titanId: titan.id,
    engine: 'chrome',
  })
  const paths = await page.evaluate(async () => {
    const paths: string[] = []

    for (const [
      width,
      height,
    ] of [
        [
          2400,
          1200,
        ],
        [
          600,
          2400,
        ],
        [
          80,
          60,
        ],
      ] as const) {
      const canvas = document.createElement('canvas')
      canvas.width = width
      canvas.height = height
      const context = canvas.getContext('2d')

      if (!context) {
        throw new Error('Could not create the image fixture canvas')
      }

      context.fillStyle = '#387eaa'
      context.fillRect(
        0,
        0,
        width,
        height,
      )
      context.fillStyle = '#edb862'
      context.fillRect(
        0,
        0,
        width / 2,
        height / 2,
      )
      const body = await new Promise<Blob | null>(resolve => canvas.toBlob(
        resolve,
        'image/png',
      ))

      if (!body) {
        throw new Error('Could not encode the image fixture')
      }

      const token = document.querySelector<HTMLMetaElement>('meta[name=othrys-token]')?.content

      if (!token) {
        throw new Error('Missing attachment upload token')
      }

      const response = await fetch(
        'attachments',
        {
          method: 'POST',
          headers: {
            authorization: `Bearer ${token}`,
            'content-type': 'image/png',
          },
          body,
        },
      )

      if (!response.ok) {
        throw new Error(`Image fixture upload failed: ${response.status}`)
      }

      paths.push((await response.json() as { path: string }).path)
    }

    return paths
  })
  const text = paths.map((
    path,
    index,
  ) => `![View ${index}](${path})`).join('\n\n')
  othrys.claude.plan({
    titan: titan.id,
    text: 'Pictures',
    reply: `${Array.from(
      { length: 200 },
      (
        _,
        index,
      ) => `Paragraph ${index}: A loaded chat with text and controls.`,
    ).join('\n\n')}\n\n${text}`,
  })
  await titan.chat({ text: 'Pictures' })
  const created = await titan.owner({
    args: [
      'task',
      'create',
      '--no-start',
      '--key',
      'image-parent',
      '--title',
      'Image container',
      '--brief',
      text,
    ],
  })
  parentTask = created.card.id as string

  await page.close()
})

for (const engine of [
  'chrome',
  'webkit',
] as const) {
  for (const touch of [
    false,
    true,
  ]) {
    const open = async () => {
      const page = await openTitan({
        port: othrys.port(),
        titanId: titan.id,
        engine,
        touch,
        viewport: touch ? {
          width: 390,
          height: 844,
        } : {
          width: 1440,
          height: 900,
        },
      })
      const chips = page.locator('[data-titan-workspace][data-active=true]').getByRole(
        'button',
        {
          name: /^View \d$/,
          exact: true,
        },
      )
      await chips.first().waitFor()
      expect(await chips.count()).toBe(3)
      await chips.first().scrollIntoViewIfNeeded()
      await nextFrames({
        page,
        count: 3,
      })

      return {
        page,
        chips,
      }
    }

    test(
      `${engine} ${touch ? 'phone' : 'desktop'}: images open fitted in the same contained viewport`,
      async () => {
        const {
          page,
          chips,
        } = await open()
        let size: {
          width: number
          height: number
        } | undefined

        for (let index = 0; index < 3; index++) {
          await chips.nth(index).focus()
          await chips.nth(index).press('Enter')
          const shown = page.getByRole(
            'dialog',
            {
              name: `View ${index}`,
              exact: true,
            },
          )
          expect(await shown.evaluate(element => ({
            popover: !!element.closest(':popover-open'),
            modal: element.matches(':modal'),
          }))).toEqual({
            popover: true,
            modal: false,
          })
          const image = shown.getByRole('img')
          await image.evaluate(async element => (element as HTMLImageElement).decode())
          const geometry = await image.evaluate(element => {
            const image = element as HTMLImageElement
            const area = image.parentElement!
            const style = getComputedStyle(image)
            const modal = image.closest('dialog')!
            const bounds = modal.getBoundingClientRect()
            const centered = Math.abs(bounds.top - (innerHeight - bounds.height) / 2) < 1
              && Math.abs(bounds.left - (innerWidth - bounds.width) / 2) < 1

            return {
              fit: style.objectFit,
              scale: new DOMMatrixReadOnly(style.transform).a,
              width: modal.clientWidth,
              height: modal.clientHeight,
              scrolls: modal.scrollHeight > modal.clientHeight,
              within: area.getBoundingClientRect().bottom <= modal.getBoundingClientRect().bottom,
              decoding: image.decoding,
              containment: getComputedStyle(area).contain,
              centered,
            }
          })
          expect(geometry.fit).toBe('contain')
          expect(geometry.centered).toBe(true)
          expect(geometry.scale).toBe(1)
          expect(geometry.scrolls).toBe(false)
          expect(geometry.within).toBe(true)
          const current = {
            width: geometry.width,
            height: geometry.height,
          }
          size ??= current
          expect(current).toEqual(size)

          if (index === 2) {
            expect(geometry.decoding).toBe('async')
            expect(geometry.containment).toBe('strict')
          }

          await page.keyboard.press('Escape')
          await shown.waitFor({ state: 'detached' })
          const restored = await chips.nth(index).evaluate(
            element => element === document.activeElement,
          )
          expect(restored).toBe(true)
        }
      },
    )
    test(
      `${engine} ${touch ? 'phone' : 'desktop'}: images zoom, pan, reset and close with Back`,
      async () => {
        const {
          page,
          chips,
        } = await open()
        const dialog = page.getByRole(
          'dialog',
          {
            name: 'View 0',
            exact: true,
          },
        )
        await chips.first().click()
        await dialog.waitFor()
        const surface = dialog.getByRole(
          'group',
          { name: 'Image zoom and pan' },
        )
        const image = dialog.getByRole('img')
        await image.evaluate(async element => (element as HTMLImageElement).decode())
        const transform = () => image.evaluate(element => {
          const matrix = new DOMMatrixReadOnly(getComputedStyle(element).transform)

          return {
            scale: matrix.a,
            x: matrix.e,
            y: matrix.f,
          }
        })

        const first = dialog.getByRole(
          'button',
          {
            name: 'Copy image',
            exact: true,
          },
        )
        const last = dialog.getByRole(
          'button',
          {
            name: 'Zoom in',
            exact: true,
          },
        )
        await last.focus()
        await page.keyboard.press('Tab')
        expect(await first.evaluate(element => element === document.activeElement)).toBe(true)
        await page.keyboard.press('Shift+Tab')
        expect(await last.evaluate(element => element === document.activeElement)).toBe(true)
        await chips.first().focus()
        expect(await first.evaluate(element => element === document.activeElement)).toBe(true)

        if (touch) {
          await surface.tap()
          expect((await transform()).scale).toBe(1)
          await surface.tap()
        } else {
          await surface.click()
        }

        await expect.poll(async () => (await transform()).scale).toBe(2)
        const bounds = (await surface.boundingBox())!
        const x = bounds.x + bounds.width / 2
        const y = bounds.y + bounds.height / 2

        if (touch && engine === 'chrome') {
          const cdp = await page.context().newCDPSession(page)
          await cdp.send(
            'Input.dispatchTouchEvent',
            {
              type: 'touchStart',
              touchPoints: [
                {
                  x,
                  y,
                  id: 1,
                },
              ],
            },
          )
          await cdp.send(
            'Input.dispatchTouchEvent',
            {
              type: 'touchMove',
              touchPoints: [
                {
                  x: x + 60,
                  y,
                  id: 1,
                },
              ],
            },
          )
          await cdp.send(
            'Input.dispatchTouchEvent',
            {
              type: 'touchEnd',
              touchPoints: [],
            },
          )
          expect((await transform()).x).toBeGreaterThan(0)
          await dialog.getByRole(
            'button',
            {
              name: 'Fit image',
              exact: true,
            },
          ).click()
          await cdp.send(
            'Input.dispatchTouchEvent',
            {
              type: 'touchStart',
              touchPoints: [
                {
                  x: x - 30,
                  y,
                  id: 1,
                },
                {
                  x: x + 30,
                  y,
                  id: 2,
                },
              ],
            },
          )
          await cdp.send(
            'Input.dispatchTouchEvent',
            {
              type: 'touchMove',
              touchPoints: [
                {
                  x: x - 60,
                  y,
                  id: 1,
                },
                {
                  x: x + 60,
                  y,
                  id: 2,
                },
              ],
            },
          )
          await cdp.send(
            'Input.dispatchTouchEvent',
            {
              type: 'touchEnd',
              touchPoints: [],
            },
          )
          expect((await transform()).scale).toBeGreaterThan(1)
        } else {
          const beforeDrag = await transform()
          await page.mouse.move(
            x,
            y,
          )
          await page.mouse.down()
          await page.mouse.move(
            x + 4,
            y,
          )
          expect(await transform()).toEqual(beforeDrag)
          await page.mouse.move(
            x + 60,
            y,
            { steps: 3 },
          )
          await page.mouse.up()
          expect((await transform()).x).toBeGreaterThan(0)
        }

        await dialog.getByRole(
          'button',
          {
            name: 'Fit image',
            exact: true,
          },
        ).click()
        expect(await transform()).toEqual({
          scale: 1,
          x: 0,
          y: 0,
        })

        if (engine === 'webkit' && !touch) {
          await surface.evaluate(
            (
              element,
              at,
            ) => {
              for (const [
                type,
                scale,
              ] of [
                  [
                    'gesturestart',
                    1,
                  ],
                  [
                    'gesturechange',
                    2,
                  ],
                  [
                    'gestureend',
                    2,
                  ],
                ] as const) {
                const event = new Event(
                  type,
                  {
                    bubbles: true,
                    cancelable: true,
                  },
                )
                Object.assign(
                  event,
                  {
                    scale,
                    clientX: at.x,
                    clientY: at.y,
                  },
                )
                element.dispatchEvent(event)
              }
            },
            {
              x,
              y,
            },
          )
          expect((await transform()).scale).toBe(2)
          await dialog.getByRole(
            'button',
            {
              name: 'Fit image',
              exact: true,
            },
          ).click()
        }

        if (!touch) {
          await page.mouse.move(
            x,
            y,
          )
          await page.mouse.wheel(
            0,
            -10000,
          )
          await expect.poll(async () => (await transform()).scale).toBe(4)
          await page.mouse.wheel(
            0,
            10000,
          )
          await expect.poll(async () => (await transform()).scale).toBe(1)
        }

        await dialog.getByRole(
          'button',
          {
            name: 'Zoom in',
            exact: true,
          },
        ).click()
        await expect.poll(async () => (await transform()).scale).toBe(2)
        await page.setViewportSize(touch ? {
          width: 844,
          height: 390,
        } : {
          width: 1100,
          height: 700,
        })
        await expect.poll(async () => (await transform()).scale).toBe(1)
        await page.goBack()
        await dialog.waitFor({ state: 'detached' })
        expect(new URL(page.url()).pathname).toBe(`/titan/${titan.id}/`)
        await chips.first().click()
        const close = dialog.getByRole(
          'button',
          {
            name: 'Close',
            exact: true,
          },
        )
        await close.evaluate(element => {
          if (element instanceof HTMLButtonElement) {
            element.click()
            element.click()
          }
        })
        await dialog.waitFor({ state: 'detached' })
        expect(new URL(page.url()).pathname).toBe(`/titan/${titan.id}/`)
        await chips.first().click()
        await dialog.waitFor()

        if (touch) {
          await page.touchscreen.tap(
            1,
            1,
          )
        } else {
          await page.mouse.click(
            1,
            1,
          )
        }

        await dialog.waitFor({ state: 'detached' })
      },
    )
  }
}

for (const engine of [
  'chrome',
  'webkit',
] as const) {
  test(
    `${engine}: an image popover inside a task modal keeps focus and closes independently`,
    async () => {
      const page = await openTitan({
        port: othrys.port(),
        titanId: titan.id,
        engine,
      })
      await page.goto(`http://127.0.0.1:${othrys.port()}/titan/${titan.id}/?task=${parentTask}`)
      const parent = page.getByRole(
        'dialog',
        {
          name: 'Image container',
          exact: true,
        },
      )
      await parent.getByRole(
        'tab',
        {
          name: 'Summary',
          exact: true,
        },
      ).click()
      const opener = parent.getByRole(
        'button',
        {
          name: 'View 0',
          exact: true,
        },
      ).first()
      await opener.click()
      const image = page.getByRole(
        'dialog',
        {
          name: 'View 0',
          exact: true,
        },
      )
      await image.getByRole(
        'button',
        {
          name: 'Zoom in',
          exact: true,
        },
      ).click()
      const picture = image.getByRole('img')
      await expect.poll(() => picture.evaluate(element => {
        const transform = getComputedStyle(element).transform

        return new DOMMatrixReadOnly(transform).a
      })).toBe(2)
      expect(await image.evaluate(element => element.contains(document.activeElement))).toBe(true)
      await page.keyboard.press('Escape')
      await image.waitFor({ state: 'detached' })
      expect(await parent.isVisible()).toBe(true)
      expect(await opener.evaluate(element => element === document.activeElement)).toBe(true)
    },
  )
}
