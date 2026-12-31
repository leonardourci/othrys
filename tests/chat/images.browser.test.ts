// Runs for: apps/web/src/chat, apps/web/src/projects, apps/web/src/tasks
// Holds: pictures of the documents folder and of a task's own folder show in its chat, whatever way their path is written; Chrome and WebKit at desktop and touch phone widths open landscape, portrait and small images fitted in the same popover-backed dialog size, trap Tab and programmatic focus, dismiss the backdrop, work inside a floating task card, keep image rendering contained and asynchronous, zoom and pan with a mouse, touch double-tap, and wheel, and close through Escape, Back and Close. Chrome also exercises native two-finger pinch and touch pan; desktop WebKit exercises Safari gesture events.
import { mkdirSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import type { Locator, Page, WebSocketRoute } from 'playwright-core'
import { beforeAll, expect, onTestFinished, test } from 'vitest'
import { othrysHome } from '#store/paths.ts'
import { taskFolder } from '../setup/task-folder.ts'
import { startOthrys, until, type Titan, type Othrys } from '../setup/othrys.ts'
import { focusFromPill, nextFrames, openTitan } from '../setup/browser/page.ts'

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

async function openChips({
  engine,
  touch,
}: {
  engine: 'chrome' | 'webkit'
  touch: boolean
}) {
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
    { name: /^View \d$/ },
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

for (const {
  engine,
  touch,
} of [
    {
      engine: 'chrome',
      touch: false,
    },
    {
      engine: 'webkit',
      touch: true,
    },
  ] as const) {
  test(
    `${engine} ${touch ? 'phone' : 'desktop'}: images open fitted in the same contained viewport`,
    async () => {
      const {
        page,
        chips,
      } = await openChips({
        engine,
        touch,
      })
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

        await page.keyboard.press('Escape')
        await shown.waitFor({ state: 'detached' })
        const restored = await chips.nth(index).evaluate(
          element => element === document.activeElement,
        )
        expect(restored).toBe(true)
      }
    },
  )
}

for (const {
  engine,
  touch,
} of [
    {
      engine: 'chrome',
      touch: false,
    },
    {
      engine: 'chrome',
      touch: true,
    },
    {
      engine: 'webkit',
      touch: false,
    },
  ] as const) {
  test(
    `${engine} ${touch ? 'phone' : 'desktop'}: images zoom, pan, reset and close with Back`,
    async () => {
      const {
        page,
        chips,
      } = await openChips({
        engine,
        touch,
      })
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

for (const engine of [
  'chrome',
  'webkit',
] as const) {
  test(
    `${engine}: an image popover inside a floating task card keeps focus and closes independently`,
    async () => {
      const page = await openTitan({
        port: othrys.port(),
        titanId: titan.id,
        engine,
      })
      await page.locator(`[data-column] [data-card="${parentTask}"]`).click()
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

  test(
    `${engine}: an image opened from a focused card is still on top after Settings`,
    async () => {
      const page = await openTitan({
        port: othrys.port(),
        titanId: titan.id,
        engine,
      })
      await focusFromPill({
        page,
        card: page.locator('[data-column] .card').filter({ has: page.locator(`[data-card="${parentTask}"]`) }),
      })
      const parent = page.locator('[data-floating-card]:modal')
      await parent.getByRole(
        'button',
        {
          name: 'View 0',
          exact: true,
        },
      ).first()
        .click()
      const zoomIn = page.getByRole(
        'dialog',
        {
          name: 'View 0',
          exact: true,
        },
      ).getByRole(
        'button',
        {
          name: 'Zoom in',
          exact: true,
        },
      )
      await zoomIn.waitFor()
      await page.keyboard.press('ControlOrMeta+,')
      await page.getByRole(
        'button',
        { name: 'Close Settings' },
      ).click()
      await zoomIn.click()
      await page.keyboard.press('Escape')
      await zoomIn.waitFor({ state: 'detached' })
      expect(await parent.isVisible()).toBe(true)
    },
  )
}

const PIXEL = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
)
const PHONE = {
  width: 390,
  height: 844,
}

const TALL_ENOUGH_FOR_EVERY_PICTURE_IN_SIGHT = {
  width: 1440,
  height: 2400,
}

const titanChat = ({
  page,
  titanId,
}: {
  page: Page
  titanId: string
}) => page.locator(`[data-titan-workspace="${titanId}"] .titan-chat`)

const savePicture = ({ path }: { path: string }) => {
  mkdirSync(
    dirname(path),
    { recursive: true },
  )
  writeFileSync(
    path,
    PIXEL,
  )
}

const homeWithTilde = () => {
  const kept = process.env.HOME
  process.env.HOME = dirname(othrysHome())
  onTestFinished(() => {
    if (kept === undefined) {
      delete process.env.HOME
    } else {
      process.env.HOME = kept
    }
  })

  return `~/${basename(othrysHome())}`
}

const tops = async ({ pictures }: { pictures: Locator }) => {
  const frames = await Promise.all((await pictures.all()).map(picture => picture.boundingBox()))

  return frames.map(frame => Math.round(frame!.y))
}

test(
  'a picture of the documents folder shows in the chat however its path is written, and a path without a file stays text',
  async () => {
    const tilde = homeWithTilde()
    const home = othrysHome()

    for (const name of [
      'one',
      'two',
      'three',
      'four',
    ]) {
      savePicture({
        path: join(
          home,
          'documents',
          'shown',
          `${name}.png`,
        ),
      })
    }

    const asker = await othrys.titan()
    othrys.claude.plan({
      titan: asker.id,
      text: 'Show them',
      reply: [
        `It is in ${home}/documents/shown/one.png now.`,
        `- also \`${tilde}/documents/shown/two.png\``,
        '![The third](documents/shown/three.png)\n![The fourth](documents/shown/four.png)',
        'Not there: documents/shown/gone.png',
        'Not ours: ~/Desktop/shown.png',
      ].join('\n\n'),
    })
    await asker.chat({ text: 'Show them' })
    const page = await openTitan({
      port: othrys.port(),
      titanId: asker.id,
      engine: 'chromium',
      viewport: TALL_ENOUGH_FOR_EVERY_PICTURE_IN_SIGHT,
    })
    let release = () => {}
    const held = new Promise<void>(resolve => {
      release = resolve
    })
    await page.route(
      '**/documents/shown/**',
      async route => {
        await held
        await route.continue()
      },
    )
    await page.reload()
    const chat = titanChat({
      page,
      titanId: asker.id,
    })
    const reply = chat.locator('.message-block')
    const pictures = chat.locator('.chat-picture')
    const loading = chat.locator('.chat-picture-place[data-loading]')
    await expect.poll(() => loading.count()).toBe(5)
    const below = reply.getByText('Not ours: ~/Desktop/shown.png')
    const gone = chat.locator('.chat-picture-place').last()
    const stream = chat.locator('.chat-stream')
    const room = () => stream.evaluate(element => element.scrollHeight)
    const before = await room()
    const { height: placeOfGone } = (await gone.boundingBox())!
    release()
    await reply.getByText('Not there: documents/shown/gone.png').waitFor()
    await expect.poll(() => loading.count()).toBe(0)
    const labels = await Promise.all((await pictures.all()).map(picture => picture.getAttribute('aria-label')))
    expect(labels).toEqual([
      'one.png',
      'two.png',
      'The third',
      'The fourth',
    ])
    expect(before - await room()).toBeGreaterThanOrEqual(placeOfGone)
    expect(before - await room()).toBeLessThan(placeOfGone * 1.2)
    await reply.getByText('It is in one.png now.').waitFor()
    await below.waitFor()
    expect((await reply.allInnerTexts()).join('\n')).not.toContain(home)

    const [
      , , third,
      fourth,
    ] = await tops({ pictures })
    expect(third).toBe(fourth)
    await page.setViewportSize(PHONE)
    await expect.poll(async () => {
      const [
        , , above,
        below,
      ] = await tops({ pictures })

      return below! > above!
    }).toBe(true)

    await pictures.nth(2).click()
    await page.getByRole(
      'dialog',
      { name: 'The third' },
    ).getByRole('img')
      .waitFor()
  },
)

test(
  'a picture whose file comes after its path shows a few seconds later, or when the text comes into view again',
  async () => {
    const folder = join(
      othrysHome(),
      'documents',
      'late',
    )
    const asker = await othrys.titan()
    othrys.claude.plan({
      titan: asker.id,
      text: 'Draw it',
      reply: `First: documents/late/one.png${'\n\nMore text.'.repeat(80)}\n\nLast: documents/late/two.png`,
    })
    await asker.chat({ text: 'Draw it' })
    let refusals = 0
    const page = await openTitan({
      port: othrys.port(),
      titanId: asker.id,
      engine: 'chromium',
      beforeLoad: async ({ page }) => {
        page.on(
          'response',
          response => {
            if (response.url().includes('/documents/late/one.png') && response.status() === 404) {
              refusals++
            }
          },
        )
      },
    })
    const chat = titanChat({
      page,
      titanId: asker.id,
    })
    const messages = chat.locator('.chat-messages')
    await chat.getByText('Last: documents/late/two.png').waitFor()
    savePicture({
      path: join(
        folder,
        'two.png',
      ),
    })
    await chat.getByRole(
      'button',
      { name: 'two.png' },
    ).waitFor()
    await chat.getByText('Last: two.png').waitFor()

    const scrollTo = ({ top }: { top: number }) => messages.evaluate(
      (
        element,
        place,
      ) => element.scrollTo(
        0,
        place,
      ),
      top,
    )
    await scrollTo({ top: 0 })
    await chat.getByText('First: documents/late/one.png').waitFor()
    await until({
      what: 'the last look by the clock for the missing picture',
      check: () => refusals >= 3,
    })
    await scrollTo({ top: 1_000_000 })
    const missingPicture = chat.getByText(
      'documents/late/one.png',
      { exact: true },
    )
    await expect.poll(() => missingPicture.evaluate(element => new Promise<boolean>(resolve => {
      const observer = new IntersectionObserver(([entry]) => {
        observer.disconnect()
        resolve(entry!.isIntersecting)
      })
      observer.observe(element)
    }))).toBe(false)
    savePicture({
      path: join(
        folder,
        'one.png',
      ),
    })
    await scrollTo({ top: 0 })
    await chat.getByRole(
      'button',
      { name: 'one.png' },
    ).waitFor()
  },
)

test(
  'a picture whose file came while the connection was lost shows once it is back',
  async () => {
    const asker = await othrys.titan()
    othrys.claude.plan({
      titan: asker.id,
      text: 'Draw it later',
      reply: 'It comes: documents/lost/one.png',
    })
    await asker.chat({ text: 'Draw it later' })
    let isLost = false
    const sockets: WebSocketRoute[] = []
    let refusals = 0
    const page = await openTitan({
      port: othrys.port(),
      titanId: asker.id,
      engine: 'chromium',
      beforeLoad: async ({ page }) => {
        page.on(
          'response',
          response => {
            if (response.url().includes('/documents/lost/') && response.status() === 404) {
              refusals++
            }
          },
        )
        await page.routeWebSocket(
          /\/ws(\?|$)/,
          socket => {
            if (isLost) {
              void socket.close()

              return
            }

            socket.connectToServer()
            sockets.push(socket)
          },
        )
      },
    })
    const chat = titanChat({
      page,
      titanId: asker.id,
    })
    await chat.getByText('It comes: documents/lost/one.png').waitFor()
    await until({
      what: 'the last look by the clock for the missing picture',
      check: () => refusals >= 3,
    })
    isLost = true
    await Promise.all(sockets.map(socket => socket.close()))
    await page.getByText('Connection lost. Reconnecting automatically.').waitFor()
    savePicture({
      path: join(
        othrysHome(),
        'documents',
        'lost',
        'one.png',
      ),
    })
    isLost = false
    await chat.getByRole(
      'button',
      { name: 'one.png' },
    ).waitFor()
  },
)

test(
  'a chat of a task shows the pictures of its own folder, and Titan\'s chat leaves their paths alone',
  async () => {
    const asker = await othrys.titan()
    const { worker } = await asker.startTask({ key: 'draws' })
    const task = (await asker.task({ key: 'draws' })).id as string
    const path = join(
      taskFolder({ task }),
      'pictures',
      'screen.png',
    )
    savePicture({ path })
    othrys.claude.plan({
      match: ({ text }) => text.includes('Where is it?'),
      reply: `Here: ${path}`,
    })
    await asker.owner({
      args: [
        'send',
        '--task',
        'draws',
        '--text',
        'Where is it?',
      ],
    })
    await expect.poll(() => worker.received.join('\n')).toContain('Where is it?')
    othrys.claude.plan({
      titan: asker.id,
      text: 'And you?',
      reply: `Its picture is ${path}`,
    })
    await asker.chat({ text: 'And you?' })
    const page = await openTitan({
      port: othrys.port(),
      titanId: asker.id,
      engine: 'chromium',
    })
    await page.locator(`[data-column] [data-card="${task}"]`).click()
    const picture = page.locator('.task-chat').getByRole(
      'button',
      { name: 'screen.png' },
    )
    await expect.poll(() => picture.locator('img').evaluate(image => (image as HTMLImageElement).naturalWidth)).toBe(1)
    const chat = titanChat({
      page,
      titanId: asker.id,
    })
    await chat.getByText('Its picture is')
      .waitFor()
    expect(await chat.locator('.chat-picture').count()).toBe(0)
  },
)
