import { beforeAll, expect, onTestFinished, test } from 'vitest'
import type { Locator, Page } from 'playwright-core'
import { startOthrys, until, type Titan, type Othrys } from '../setup/othrys.ts'
import { appendRecords } from '../setup/transcripts.ts'
import { nextFrames, openTitan } from './page.ts'
import { blanks, chatLog, jumps, mark, offEnd, recordChats, scrolledBack } from './chat-frames.ts'

let othrys: Othrys

beforeAll(async () => {
  othrys = await startOthrys()
})

const TITAN_CHAT = 'Titan conversation'
const SETTLING_FRAMES = 10
const PHONE = {
  width: 390,
  height: 844,
}
const KEYBOARD_OPEN = {
  width: 390,
  height: 500,
}
// Enough of a workday that the chat opens on its latest page and has older ones to load: long thinking fills a page
// in a few dozen turns.
const LONG_DAY = 80
const THINKING_REPEATS = 200
const SHORT_DAY = 30
const SCROLL_STEP_PX = 600
const MOST_STEPS = 150
const STEPS_PAST_OLDER_PAGE = 10

type Engine = 'chrome' | 'webkit'
type Input = 'wheel' | 'touch'

interface Device {
  device: string
  engine: Engine
  touch: boolean
  viewport?: typeof PHONE
  input: Input
}

const DESKTOP: Device = {
  device: 'desktop',
  engine: 'chrome',
  touch: false,
  input: 'wheel',
}
const PHONE_TOUCH: Device = {
  device: 'a phone',
  engine: 'chrome',
  touch: true,
  viewport: PHONE,
  input: 'touch',
}
// Mobile WebKit takes no wheel or touch scrolling from Playwright, so Safari's rendering is checked at phone width by
// wheel.
const SAFARI_WIDTH: Device = {
  device: 'WebKit at phone width',
  engine: 'webkit',
  touch: false,
  viewport: PHONE,
  input: 'wheel',
}

// A day of work with Titan: questions, thinking, tool calls and replies with lists and code.
const workday = ({ turns }: { turns: number }) => Array.from(
  { length: turns },
  (
    _,
    turn,
  ) => [
    {
      type: 'user' as const,
      content: `Question ${turn}: how is the release going and what is left for the dashboard?`,
    },
    {
      type: 'assistant' as const,
      content: [
        {
          type: 'thinking',
          thinking: `Checking the board for turn ${turn}. `.repeat(THINKING_REPEATS),
          signature: 'signature',
        },
      ],
    },
    {
      type: 'assistant' as const,
      content: [
        {
          type: 'tool_use',
          id: `toolu_board_${turn}`,
          name: 'Bash',
          input: { command: `othrys task list --column release-${turn}` },
        },
      ],
    },
    {
      type: 'user' as const,
      content: [
        {
          type: 'tool_result',
          tool_use_id: `toolu_board_${turn}`,
          content: 'ok',
        },
      ],
    },
    {
      type: 'assistant' as const,
      content: `Answer ${turn}.\n\n${'The release notes are drafted and the migration ran on staging without errors. '.repeat(1 + turn % 4)}\n\n- the dashboard loads in under a second\n- two reviews are open\n- the changelog needs a last pass${turn % 3 === 0 ? '\n\n```sh\npnpm run build && pnpm test\n```' : ''}`,
    },
  ],
).flat()

const workspace = ({ page }: { page: Page }) => page.locator('[data-titan-workspace][data-active=true]')

const conversation = ({ page }: { page: Page }) => workspace({ page }).getByRole(
  'region',
  { name: TITAN_CHAT },
)

const jumpButton = ({ page }: { page: Page }) => workspace({ page }).getByRole(
  'button',
  { name: 'Jump to latest' },
)

const titanStatus = ({ page }: { page: Page }) => workspace({ page }).getByRole(
  'status',
  { name: 'Titan status' },
)

const composer = ({ page }: { page: Page }) => workspace({ page }).getByRole(
  'textbox',
  {
    name: 'Reply to Titan',
    exact: true,
  },
)

async function openWorkday({
  turns,
  device,
}: {
  turns: number
  device: Device
}) {
  const titan = await othrys.titan()
  const session = await titan.chat({ text: 'Start the day' })
  await appendRecords({
    session,
    records: workday({ turns }),
  })
  // A turn after the written history, so the chat holds no live reply from before it.
  await titan.chat({ text: 'Good morning' })
  await until({
    what: 'Titan to answer good morning',
    check: () => session.answered === session.received.length,
  })
  const page = await openTitan({
    port: othrys.port(),
    titanId: titan.id,
    engine: device.engine,
    reducedMotion: true,
    viewport: device.viewport,
    touch: device.touch,
    beforeLoad: async ({ page }) => {
      await page.addInitScript(recordChats)
    },
  })
  await conversation({ page }).getByText(`Answer ${turns - 1}.`)
    .filter({ visible: true })
    .waitFor()
  await nextFrames({
    page,
    count: SETTLING_FRAMES,
  })

  return {
    titan,
    session,
    page,
  }
}

// One owner scroll: a wheel notch, or a touch drag that flings on.
async function scroll({
  page,
  chat,
  input,
  by,
}: {
  page: Page
  chat: Locator
  input: Input
  // Positive reads back, negative reads on.
  by: number
}) {
  if (input === 'wheel') {
    await chat.hover()
    await page.mouse.wheel(
      0,
      -by,
    )
  } else {
    const box = await chat.boundingBox()

    if (!box) {
      throw new Error('The chat is not on screen')
    }

    const cdp = await page.context().newCDPSession(page)
    await cdp.send(
      'Input.synthesizeScrollGesture',
      {
        x: box.x + box.width / 2,
        y: box.y + box.height / 2,
        yDistance: by,
        speed: 3000,
        gestureSourceType: 'touch',
        preventFling: false,
      },
    )
    await cdp.detach()
    // The fling runs on after the gesture; the next drag starts once it rests.
    await chat.evaluate(async element => {
      let still = 0
      let top = element.scrollTop

      while (still < 3) {
        await new Promise(requestAnimationFrame)
        still = element.scrollTop === top ? still + 1 : 0
        top = element.scrollTop
      }
    })
  }

  await nextFrames({
    page,
    count: 2,
  })
}

const loadedRows = ({ chat }: { chat: Locator }) => chat.locator('[data-entry-id]').count()

function holdTurn({
  titan,
  text,
}: {
  titan: Titan
  text: string
}) {
  const turn = othrys.claude.plan({
    titan: titan.id,
    match: ({ text: prompt }) => prompt.includes(text),
    partial: 'Shipping now. ',
    reply: `Shipping now. ${'The tag is pushed and the release notes are published. '.repeat(12)}`,
    tool: {
      id: 'toolu_release',
      name: 'Bash',
      input: { command: 'pnpm release' },
    },
    hold: true,
  })
  onTestFinished(() => turn.release())

  return turn
}

const imageReply = ({ session }: { session: Parameters<typeof appendRecords>[0]['session'] }) => appendRecords({
  session,
  records: [
    {
      type: 'assistant',
      content: 'Here is the release page:\n\n[image: /tmp/release.png]\n\nThe summary follows the image.',
    },
  ],
})

const pasteImage = ({ field }: { field: Locator }) => field.evaluate(element => {
  const pasted = new DataTransfer()
  pasted.items.add(new File(
    [
      Uint8Array.from(
        atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='),
        character => character.charCodeAt(0),
      ),
    ],
    'shot.png',
    { type: 'image/png' },
  ))
  element.dispatchEvent(new ClipboardEvent(
    'paste',
    {
      clipboardData: pasted,
      bubbles: true,
      cancelable: true,
    },
  ))
})

test.each([
  DESKTOP,
  PHONE_TOUCH,
])(
  'on $device, at the end of Titan\'s chat, typing, an attachment, the keyboard, sending, thinking, tool calls, the streamed reply and an image keep the end in view and every message on the page',
  async ({ ...device }) => {
    const {
      titan,
      session,
      page,
    } = await openWorkday({
      turns: SHORT_DAY,
      device,
    })
    const chat = conversation({ page })
    const field = composer({ page })
    const since = await mark({ page })
    const turn = holdTurn({
      titan,
      text: 'Ship',
    })

    if (device.touch) {
      await field.tap()
      await page.setViewportSize(KEYBOARD_OPEN)
      await page.keyboard.type('Ship the release')
    } else {
      await field.click()
      await page.keyboard.type('Ship')

      for (const word of [
        'the',
        'release',
      ]) {
        await page.keyboard.press('Shift+Enter')
        await page.keyboard.type(word)
      }
    }

    await pasteImage({ field })
    await field.locator('[data-source^="[image: "]:not([data-source*="/pending-image/"])').waitFor()

    if (device.touch) {
      await workspace({ page }).getByRole(
        'button',
        { name: 'Send reply' },
      )
        .tap()
    } else {
      await page.keyboard.press('Enter')
    }

    const sent = chat.locator('[data-entry-id][aria-label="You"]').filter({ hasText: 'Ship' })
    await sent.waitFor()
    const sentBubble = await sent.elementHandle()
    await chat.getByText('Shipping now.').filter({ visible: true })
      .waitFor()
    turn.release()
    await chat.getByText('The tag is pushed and the release notes are published.').filter({ visible: true })
      .waitFor()
    await imageReply({ session })
    await chat.getByText('The summary follows the image.').filter({ visible: true })
      .waitFor()

    if (device.touch) {
      await page.setViewportSize(PHONE)
    }

    await nextFrames({
      page,
      count: SETTLING_FRAMES,
    })
    const {
      frames,
      removed,
    } = await chatLog({
      page,
      label: TITAN_CHAT,
      since,
    })
    expect(frames.length).toBeGreaterThan(SETTLING_FRAMES)
    expect(offEnd({ frames })).toEqual([])
    expect(frames.filter(frame => frame.away)).toEqual([])
    expect(removed).toEqual([])
    expect(await sentBubble?.evaluate(bubble => bubble.isConnected)).toBe(true)
    expect(await jumpButton({ page }).count()).toBe(0)
  },
)

test.each([
  DESKTOP,
  PHONE_TOUCH,
])(
  'on $device, reading back in Titan\'s chat, new messages, status rows coming and going, an image and the keyboard move nothing on screen, and Jump to latest shows until it takes the reader to the end',
  async ({ ...device }) => {
    const {
      titan,
      session,
      page,
    } = await openWorkday({
      turns: SHORT_DAY,
      device,
    })
    const chat = conversation({ page })
    expect(await jumpButton({ page }).count()).toBe(0)

    for (let step = 0; step < 3; step++) {
      await scroll({
        page,
        chat,
        input: device.input,
        by: SCROLL_STEP_PX,
      })
    }

    await jumpButton({ page }).waitFor()
    await nextFrames({
      page,
      count: SETTLING_FRAMES,
    })
    const since = await mark({ page })
    const turn = holdTurn({
      titan,
      text: 'Ship it while I read',
    })
    await titan.chat({ text: 'Ship it while I read' })
    await titanStatus({ page }).waitFor()

    if (device.touch) {
      await composer({ page }).focus()
      await page.setViewportSize(KEYBOARD_OPEN)
      await nextFrames({
        page,
        count: SETTLING_FRAMES,
      })
      await page.setViewportSize(PHONE)
    }

    turn.release()
    await titanStatus({ page }).waitFor({ state: 'detached' })
    await imageReply({ session })
    await chat.getByText('The summary follows the image.').waitFor({ state: 'attached' })
    await nextFrames({
      page,
      count: SETTLING_FRAMES,
    })
    const {
      frames,
      removed,
    } = await chatLog({
      page,
      label: TITAN_CHAT,
      since,
    })
    expect(frames.length).toBeGreaterThan(SETTLING_FRAMES)
    expect(jumps({
      frames,
      direction: 'still',
    })).toEqual([])
    expect(new Set(frames.map(frame => frame.top)).size).toBe(1)
    expect(frames.filter(frame => !frame.away)).toEqual([])
    expect(removed).toEqual([])

    const reading = await mark({ page })

    if (device.touch) {
      await jumpButton({ page }).tap()
    } else {
      await jumpButton({ page }).click()
    }

    await jumpButton({ page }).waitFor({ state: 'detached' })
    await nextFrames({
      page,
      count: SETTLING_FRAMES,
    })
    const atEnd = await chatLog({
      page,
      label: TITAN_CHAT,
      since: reading,
    })
    expect(offEnd({ frames: atEnd.frames.slice(-SETTLING_FRAMES) })).toEqual([])
    expect(atEnd.removed).toEqual([])
  },
)

test.each([
  DESKTOP,
  PHONE_TOUCH,
  SAFARI_WIDTH,
])(
  'on $device, scrolling up through Titan\'s history and its older pages and back down moves every row on screen with the scroll, paints each one and never scrolls back',
  async ({ ...device }) => {
    const { page } = await openWorkday({
      turns: LONG_DAY,
      device,
    })
    const chat = conversation({ page })
    const opened = await loadedRows({ chat })
    const up = await mark({ page })
    let stepsPastOlderPage = 0

    for (let step = 0; step < MOST_STEPS && stepsPastOlderPage < STEPS_PAST_OLDER_PAGE; step++) {
      await scroll({
        page,
        chat,
        input: device.input,
        by: SCROLL_STEP_PX,
      })

      if (await loadedRows({ chat }) > opened) {
        stepsPastOlderPage++
      }
    }

    expect(stepsPastOlderPage).toBe(STEPS_PAST_OLDER_PAGE)
    await nextFrames({
      page,
      count: SETTLING_FRAMES,
    })
    const down = await mark({ page })

    for (let step = 0; step < STEPS_PAST_OLDER_PAGE; step++) {
      await scroll({
        page,
        chat,
        input: device.input,
        by: -SCROLL_STEP_PX,
      })
    }

    await nextFrames({
      page,
      count: SETTLING_FRAMES,
    })
    const all = await chatLog({
      page,
      label: TITAN_CHAT,
      since: up,
    })
    const readingBack = all.frames.filter(frame => frame.index <= down)
    const readingOn = all.frames.filter(frame => frame.index > down)
    expect(readingBack.length).toBeGreaterThan(SETTLING_FRAMES)
    expect(readingOn.length).toBeGreaterThan(SETTLING_FRAMES)
    expect(jumps({
      frames: readingBack,
      direction: 'up',
    })).toEqual([])
    expect(jumps({
      frames: readingOn,
      direction: 'down',
    })).toEqual([])
    expect(scrolledBack({
      frames: readingBack,
      direction: 'up',
    })).toEqual([])
    expect(scrolledBack({
      frames: readingOn,
      direction: 'down',
    })).toEqual([])
    expect(blanks({ frames: all.frames })).toEqual([])
    expect(all.removed).toEqual([])
  },
)
