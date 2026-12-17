import { beforeAll, expect, test } from 'vitest'
import type { Locator, Page } from 'playwright-core'
import { startOthrys, type Othrys } from '../setup/othrys.ts'
import { workerLine } from '../setup/worker-log.ts'
import { nextFrames, openTitan } from './page.ts'

const REPLY = 'alpha bravo charlie delta echo foxtrot x golf hotel india juliet kilo lima mike november oscar papa quebec romeo sierra tango uniform victor whiskey xray yankee zulu'
const PHONE = {
  width: 390,
  height: 844,
}
const WIDE = {
  width: 1440,
  height: 900,
}

let othrys: Othrys

beforeAll(async () => {
  othrys = await startOthrys()
})

async function open({
  touch,
  viewport,
  engine = 'chrome',
}: {
  touch: boolean
  viewport: typeof PHONE
  engine?: 'chrome' | 'webkit'
}) {
  const titan = await othrys.titan()
  othrys.claude.plan({
    titan: titan.id,
    text: 'Say something',
    reply: REPLY,
  })
  await titan.chat({ text: 'Say something' })
  const page = await openTitan({
    port: othrys.port(),
    titanId: titan.id,
    viewport,
    touch,
    engine,
  })
  const workspace = page.locator('[data-titan-workspace][data-active=true]')
  const reply = workspace.getByText(
    REPLY,
    { exact: true },
  )
  await reply.waitFor()
  await settled({
    page,
    reply,
  })

  return {
    page,
    workspace,
    reply,
  }
}

// The chat follows its newest reply for a moment; a tap aimed before it stops would land on another word.
async function settled({
  page,
  reply,
}: {
  page: Page
  reply: Locator
}) {
  let same = 0
  let before = ''

  while (same < 20) {
    const now = JSON.stringify(await wordPoint({
      reply,
      word: 'alpha',
    }))
    same = now === before ? same + 1 : 0
    before = now
    await nextFrames({
      page,
      count: 1,
    })
  }
}

// Where a word sits on screen, so a test can tap it like a finger would.
const wordPoint = ({
  reply,
  word,
}: {
  reply: Locator
  word: string
}) => reply.evaluate(
  (
    element,
    chosen,
  ) => {
    const text = element.firstChild!
    const start = text.textContent!.indexOf(chosen)
    const range = document.createRange()
    range.setStart(
      text,
      start,
    )
    range.setEnd(
      text,
      start + chosen.length,
    )
    const box = range.getBoundingClientRect()

    return {
      x: box.x + box.width / 2,
      y: box.y + box.height / 2,
    }
  },
  word,
)

// The words of the reply that sit under the selection's shading, as a finger sees them.
const painted = ({ page }: { page: Page }) => page.evaluate(() => {
  const pieces = document.querySelectorAll('[data-titan-workspace][data-active=true] [data-selection-shade] > div')
  const shades = [...pieces].map(piece => {
    const box = piece.getBoundingClientRect()

    return {
      left: box.left,
      right: box.right,
      top: box.top,
      bottom: box.bottom,
    }
  })
  const text = [...document.querySelectorAll('[data-titan-workspace][data-active=true] .messages p')].map(element => element.firstChild)
    .find(node => node instanceof Text && node.data.startsWith('alpha'))

  if (!(text instanceof Text)) {
    return ''
  }

  return [...text.data.matchAll(/\S+/g)].filter(word => {
    const range = document.createRange()
    range.setStart(
      text,
      word.index,
    )
    range.setEnd(
      text,
      word.index + word[0].length,
    )
    const box = range.getBoundingClientRect()
    const x = box.x + box.width / 2
    const y = box.y + box.height / 2

    return shades.some(shade =>
      x >= shade.left && x <= shade.right && y >= shade.top && y <= shade.bottom)
  }).map(word => word[0])
    .join(' ')
})

async function doubleTap({
  page,
  reply,
  word,
}: {
  page: Page
  reply: Locator
  word: string
}) {
  const {
    x,
    y,
  } = await wordPoint({
    reply,
    word,
  })
  await page.touchscreen.tap(
    x,
    y,
  )
  await page.touchscreen.tap(
    x,
    y,
  )
}

for (const engine of [
  'chrome',
  'webkit',
] as const) {
  test(
    `${engine}: a double tap selects a word on a touch screen, a handle extends it, and Copy, Comment and Quote work`,
    async () => {
      const {
        page,
        workspace,
        reply,
      } = await open({
        engine,
        touch: true,
        viewport: PHONE,
      })
      await page.evaluate(() => {
        (window as unknown as { copied: string[] }).copied = []

        // eslint-disable-next-line othrys/object-params -- Replaces the browser's own method.
        navigator.clipboard.writeText = async text => {
          (window as unknown as { copied: string[] }).copied.push(text)
        }
      })
      const bar = workspace.getByRole(
        'group',
        {
          name: 'Selected text',
          exact: true,
        },
      )
      const handle = workspace.locator('[data-selection-handle=end]')

      const select = async () => {
        await doubleTap({
          page,
          reply,
          word: 'bravo',
        })
        await handle.waitFor()
      }

      await select()
      expect(await painted({ page })).toBe('bravo')
      expect(await page.evaluate(() => getSelection()?.toString())).toBe('')
      expect(await reply.evaluate(element => {
        const style = getComputedStyle(element)

        return style.userSelect === 'none' || style.webkitUserSelect === 'none'
      })).toBe(true)

      const startHandle = workspace.locator('[data-selection-handle=start]')

      // A drag follows the finger word by word, so it can shrink as well as extend.
      const drag = async ({
        grab,
        word,
        lift,
      }: {
        grab: Locator
        word: string
        lift: number
      }) => {
        const target = await wordPoint({
          reply,
          word,
        })
        const grip = await grab.boundingBox()
        await page.mouse.move(
          grip!.x + grip!.width / 2,
          grip!.y + grip!.height / 2,
        )
        await page.mouse.down()
        await page.mouse.move(
          target.x,
          target.y + lift,
          { steps: 6 },
        )
        await page.mouse.up()
      }

      // A tap on a handle moves that end by one word.
      await handle.tap()
      expect(await painted({ page })).toBe('bravo charlie')
      await startHandle.tap()
      expect(await painted({ page })).toBe('alpha bravo charlie')
      await drag({
        grab: startHandle,
        word: 'charlie',
        lift: -14,
      })
      expect(await painted({ page })).toBe('charlie')
      await drag({
        grab: handle,
        word: 'foxtrot',
        lift: 14,
      })
      expect(await painted({ page })).toBe('charlie delta echo foxtrot')

      // The first selected word's left half is the start and the last one's right half is the end.
      const zone = ({ edge }: { edge: 'start' | 'end' }) =>
        workspace.locator(`[data-selection-zone=${edge}]`)
      const under = ({
        word,
        side,
      }: {
        word: string
        side: number
      }) => reply.evaluate(
        (
          element,
          [
            chosen,
            at,
          ],
        ) => {
          const text = element.firstChild!
          const start = text.textContent!.indexOf(chosen)
          const range = document.createRange()
          range.setStart(
            text,
            start,
          )
          range.setEnd(
            text,
            start + chosen.length,
          )
          const box = range.getBoundingClientRect()
          const hit = document.elementFromPoint(
            box.x + box.width * at,
            box.y + box.height / 2,
          )

          return hit instanceof HTMLElement ? hit.dataset.selectionZone ?? 'page' : 'page'
        },
        [
          word,
          side,
        ] as const,
      )
      expect(await under({
        word: 'charlie',
        side: 0.25,
      })).toBe('start')
      expect(await under({
        word: 'foxtrot',
        side: 0.75,
      })).toBe('end')
      expect(await under({
        word: 'delta',
        side: 0.5,
      })).toBe('page')
      expect(await under({
        word: 'golf',
        side: 0.5,
      })).toBe('page')

      for (const edge of [
        'start',
        'end',
      ] as const) {
        expect(await zone({ edge }).evaluate(element => getComputedStyle(element).touchAction))
          .toBe('none')
      }

      // A tap on a zone steps outward like its knob, onto a one-letter word too.
      await zone({ edge: 'end' }).tap()
      expect(await painted({ page })).toBe('charlie delta echo foxtrot x')
      await zone({ edge: 'start' }).tap()
      expect(await painted({ page })).toBe('bravo charlie delta echo foxtrot x')

      // A drag that starts on a zone moves that end.
      await drag({
        grab: zone({ edge: 'end' }),
        word: 'echo',
        lift: 0,
      })
      expect(await painted({ page })).toBe('bravo charlie delta echo')
      await drag({
        grab: zone({ edge: 'start' }),
        word: 'charlie',
        lift: 0,
      })
      expect(await painted({ page })).toBe('charlie delta echo')

      await bar.getByRole(
        'button',
        {
          name: 'Copy',
          exact: true,
        },
      ).click()
      const copied = await page.evaluate(() => (window as unknown as { copied: string[] }).copied)
      expect(copied).toEqual(['charlie delta echo'])
      expect(await bar.count()).toBe(0)

      await select()
      await bar.getByRole(
        'button',
        {
          name: 'Comment',
          exact: true,
        },
      ).tap()
      const card = workspace.getByRole(
        'group',
        { name: /^Comment \d+$/ },
      )
      expect(await card.locator('mark').textContent()).toBe('bravo')
      await card.getByRole(
        'button',
        {
          name: 'Remove comment',
          exact: true,
        },
      ).click()

      await select()
      await bar.getByRole(
        'button',
        {
          name: 'Quote',
          exact: true,
        },
      ).tap()
      await expect.poll(() =>
        workspace.getByRole(
          'textbox',
          { name: 'Reply to Titan' },
        ).textContent()).toContain('bravo')

      await select()
      await page.touchscreen.tap(
        5,
        5,
      )
      await expect.poll(() => painted({ page })).toBe('')
    },
  )
}

test(
  'a mouse keeps native selection and shows no handles',
  async () => {
    const {
      page,
      workspace,
      reply,
    } = await open({
      touch: false,
      viewport: WIDE,
    })
    const {
      x,
      y,
    } = await wordPoint({
      reply,
      word: 'bravo',
    })
    await page.mouse.dblclick(
      x,
      y,
    )
    expect(await page.evaluate(() => getSelection()?.toString()
      .trim())).toBe('bravo')
    expect(await painted({ page })).toBe('')
    expect(await workspace.locator('[data-selection-handle]').count()).toBe(0)
  },
)

test(
  'a double tap in a card\'s activity selects a word and offers Copy',
  async () => {
    const titan = await othrys.titan()
    await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--key',
        'selectable',
        '--title',
        'Selectable activity',
      ],
    })
    await workerLine({
      titan,
      key: 'selectable',
      line: 'note: Gather unmistakable evidence before anything ships',
    })
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      touch: true,
      viewport: PHONE,
    })
    await page.getByRole(
      'button',
      {
        name: 'Selectable activity',
        exact: true,
      },
    ).tap()
    await page.getByRole(
      'tab',
      {
        name: 'Activity',
        exact: true,
      },
    ).tap()
    const row = page.locator('.update-row').filter({ hasText: 'unmistakable' })
      .first()
    await row.waitFor()
    await page.evaluate(() => {
      (window as unknown as { copied: string[] }).copied = []

      // eslint-disable-next-line othrys/object-params -- Replaces the browser's own method.
      navigator.clipboard.writeText = async text => {
        (window as unknown as { copied: string[] }).copied.push(text)
      }
    })
    const point = await row.evaluate(element => {
      const walker = document.createTreeWalker(
        element,
        NodeFilter.SHOW_TEXT,
      )

      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const at = node.textContent?.indexOf('unmistakable') ?? -1

        if (at >= 0) {
          const range = document.createRange()
          range.setStart(
            node,
            at,
          )
          range.setEnd(
            node,
            at + 12,
          )
          const box = range.getBoundingClientRect()

          return {
            x: box.x + box.width / 2,
            y: box.y + box.height / 2,
          }
        }
      }

      throw new Error('The activity row has no such text')
    })
    await page.touchscreen.tap(
      point.x,
      point.y,
    )
    await page.touchscreen.tap(
      point.x,
      point.y,
    )
    const copy = page.locator('.touch-copy-bar').getByRole(
      'button',
      {
        name: 'Copy',
        exact: true,
      },
    )
    await copy.tap()
    expect(await page.evaluate(() => (window as unknown as { copied: string[] }).copied)).toEqual(['unmistakable'])
  },
)
