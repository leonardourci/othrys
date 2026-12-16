import { beforeAll, expect, onTestFinished, test } from 'vitest'
import type { Locator, Page } from 'playwright-core'
import { startOthrys, until, type Titan, type Othrys } from '../setup/othrys.ts'
import { appendRecords } from '../setup/transcripts.ts'
import { nextFrames, openTitan } from './page.ts'
import { blanks, chatLog, composerBottomChanges, jumps, lastSampledFrame, offEnd, recordChatFrames, scrolledBack } from './chat-frames.ts'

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
const PAGED_HISTORY_TURNS = 80
const THINKING_REPEATS = 200
const LIVE_CHAT_HISTORY_TURNS = 30
const SCROLL_STEP_PX = 600
const MOST_STEPS = 150
const STEPS_PAST_OLDER_PAGE = 10
const SCROLL_REST_FRAMES = 3
const MAX_SCROLL_FRAMES = 240
const FLING_DRAG_MOVES = 6
const FLING_DRAG_STEP_PX = 60
const SLOW_STEP_PX = 2
const FIRST_WHEEL_STEP_PX = 1
const SLOW_STEPS = 90
const STEPS_BETWEEN_WOBBLES = 4
const WOBBLE_PX = 1
const END_TOLERANCE_PX = 1
const STATUS_CHANGE_STEPS = 15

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

const historyRecords = ({ turns }: { turns: number }) => Array.from(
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
    records: historyRecords({ turns }),
  })
  const latestTurn = await titan.chat({ text: 'Good morning' })
  await until({
    what: 'Titan to finish the turn after the seeded history',
    check: () => latestTurn.answered === latestTurn.received.length,
  })
  const page = await openTitan({
    port: othrys.port(),
    titanId: titan.id,
    engine: device.engine,
    reducedMotion: true,
    viewport: device.viewport,
    touch: device.touch,
    beforeLoad: async ({ page }) => {
      await page.addInitScript(recordChatFrames)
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

async function scrollChat({
  page,
  chat,
  input,
  towardHistory,
}: {
  page: Page
  chat: Locator
  input: Input
  towardHistory: boolean
}) {
  const wheelDelta = towardHistory ? -SCROLL_STEP_PX : SCROLL_STEP_PX

  if (input === 'wheel') {
    await chat.hover()
    await page.mouse.wheel(
      0,
      wheelDelta,
    )
  } else {
    const box = await chat.boundingBox()

    if (!box) {
      throw new Error('The chat is not on screen')
    }

    const x = box.x + box.width / 2
    const start = box.y + box.height * (towardHistory ? 0.2 : 0.8)
    const step = (towardHistory ? 1 : -1) * FLING_DRAG_STEP_PX
    const cdp = await page.context().newCDPSession(page)

    try {
      await cdp.send(
        'Input.dispatchTouchEvent',
        {
          type: 'touchStart',
          touchPoints: [
            {
              x,
              y: start,
            },
          ],
        },
      )

      for (let move = 1; move <= FLING_DRAG_MOVES; move++) {
        await nextFrames({
          page,
          count: 1,
        })
        await cdp.send(
          'Input.dispatchTouchEvent',
          {
            type: 'touchMove',
            touchPoints: [
              {
                x,
                y: start + move * step,
              },
            ],
          },
        )
      }

      await cdp.send(
        'Input.dispatchTouchEvent',
        {
          type: 'touchEnd',
          touchPoints: [],
        },
      )
    } finally {
      await cdp.detach()
    }
  }

  await waitForScrollToSettle({ chat })
  await nextFrames({
    page,
    count: 2,
  })
}

async function waitForScrollToSettle({ chat }: { chat: Locator }) {
  await chat.evaluate(
    async (
      element,
      {
        restFrames,
        maxFrames,
      },
    ) => {
      let stationaryFrames = 0
      let previousTop = element.scrollTop

      for (let frame = 0; frame < maxFrames; frame++) {
        await new Promise(requestAnimationFrame)
        stationaryFrames = element.scrollTop === previousTop ? stationaryFrames + 1 : 0
        previousTop = element.scrollTop

        if (stationaryFrames === restFrames) {
          return
        }
      }

      throw new Error(`Scroll did not settle at scrollTop ${previousTop}`)
    },
    {
      restFrames: SCROLL_REST_FRAMES,
      maxFrames: MAX_SCROLL_FRAMES,
    },
  )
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

async function typeComposerLines({
  page,
  device,
  lines,
}: {
  page: Page
  device: Device
  lines: string[]
}) {
  const field = composer({ page })
  const newLineKey = device.touch ? 'Enter' : 'Shift+Enter'

  if (device.touch) {
    await field.tap()
  } else {
    await field.click()
  }

  await field.evaluate(element => {
    const selection = element.ownerDocument.getSelection()
    const draft = element.ownerDocument.createRange()
    draft.selectNodeContents(element)
    draft.collapse(false)
    selection?.removeAllRanges()
    selection?.addRange(draft)
  })

  const hasDraft = Boolean(await field.textContent())

  for (const [
    index,
    line,
  ] of lines.entries()) {
    if (index > 0 || hasDraft) {
      await page.keyboard.press(newLineKey)
    }

    await page.keyboard.type(line)
  }
}

async function send({
  page,
  device,
}: {
  page: Page
  device: Device
}) {
  if (device.touch) {
    await workspace({ page }).getByRole(
      'button',
      { name: 'Send reply' },
    )
      .tap()
  } else {
    await page.keyboard.press('Enter')
  }
}

async function attachImage({ page }: { page: Page }) {
  const field = composer({ page })
  const chips = field.locator('[data-source^="[image: "]:not([data-source*="/pending-image/"])')
  const attached = await chips.count()
  await pasteImage({ field })
  await chips.nth(attached).waitFor()
}

async function resizeForPhoneKeyboard({ page }: { page: Page }) {
  await page.setViewportSize(KEYBOARD_OPEN)
  await nextFrames({
    page,
    count: SETTLING_FRAMES,
  })
  await page.setViewportSize(PHONE)
  await nextFrames({
    page,
    count: SETTLING_FRAMES,
  })
}

test.each([
  DESKTOP,
  PHONE_TOUCH,
])(
  'on $device, at the end of Titan\'s chat, sending, thinking, tool calls, the streamed reply and an image keep the end in view and every message on the page',
  async ({ ...device }) => {
    const {
      titan,
      session,
      page,
    } = await openWorkday({
      turns: LIVE_CHAT_HISTORY_TURNS,
      device,
    })
    const chat = conversation({ page })
    const since = await lastSampledFrame({ page })
    const turn = holdTurn({
      titan,
      text: 'Ship',
    })

    await typeComposerLines({
      page,
      device,
      lines: ['Ship the release'],
    })
    await send({
      page,
      device,
    })

    const sent = chat.locator('[data-entry-id][aria-label="You"]').filter({ hasText: 'Ship' })
    await sent.waitFor()
    const sentBubble = await sent.elementHandle()
    await chat.getByText('Shipping now.').filter({ visible: true })
      .waitFor()
    await titanStatus({ page }).waitFor()
    turn.release()
    await titanStatus({ page }).waitFor({ state: 'detached' })
    await chat.getByText('The tag is pushed and the release notes are published.').filter({ visible: true })
      .waitFor()
    await imageReply({ session })
    await chat.getByText('The summary follows the image.').filter({ visible: true })
      .waitFor()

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
    expect(blanks({ frames })).toEqual([])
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
  'on $device, reading back in Titan\'s chat, incoming messages, status changes and an image move nothing on screen, and Jump to latest takes the reader to the end',
  async ({ ...device }) => {
    const {
      titan,
      session,
      page,
    } = await openWorkday({
      turns: LIVE_CHAT_HISTORY_TURNS,
      device,
    })
    const chat = conversation({ page })
    expect(await jumpButton({ page }).count()).toBe(0)
    const latestScrollTop = await chat.evaluate(element => element.scrollTop)

    for (let step = 0; step < 3; step++) {
      await scrollChat({
        page,
        chat,
        input: device.input,
        towardHistory: true,
      })
    }

    expect(
      await chat.evaluate(element => element.scrollTop),
      'Scrolling into history',
    ).toBeLessThan(latestScrollTop)
    await jumpButton({ page }).waitFor()
    await nextFrames({
      page,
      count: SETTLING_FRAMES,
    })
    const since = await lastSampledFrame({ page })
    const turn = holdTurn({
      titan,
      text: 'Ship it while I read',
    })
    await titan.chat({ text: 'Ship it while I read' })
    await titanStatus({ page }).waitFor()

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
    expect(blanks({ frames })).toEqual([])

    const reading = await lastSampledFrame({ page })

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
    const afterJump = await chatLog({
      page,
      label: TITAN_CHAT,
      since: reading,
    })
    const reached = afterJump.frames.findIndex(frame => frame.fromBottom <= 1)
    expect(reached).toBeGreaterThanOrEqual(0)
    expect(offEnd({ frames: afterJump.frames.slice(reached) })).toEqual([])
    expect(afterJump.removed).toEqual([])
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
      turns: PAGED_HISTORY_TURNS,
      device,
    })
    const chat = conversation({ page })
    const opened = await loadedRows({ chat })
    const latestScrollTop = await chat.evaluate(element => element.scrollTop)
    const up = await lastSampledFrame({ page })
    let stepsPastOlderPage = 0

    for (let step = 0; step < MOST_STEPS && stepsPastOlderPage < STEPS_PAST_OLDER_PAGE; step++) {
      await scrollChat({
        page,
        chat,
        input: device.input,
        towardHistory: true,
      })

      if (step === 0) {
        expect(
          await chat.evaluate(element => element.scrollTop),
          'First gesture into history',
        ).toBeLessThan(latestScrollTop)
      }

      if (await loadedRows({ chat }) > opened) {
        stepsPastOlderPage++
      }
    }

    expect(stepsPastOlderPage).toBe(STEPS_PAST_OLDER_PAGE)
    await nextFrames({
      page,
      count: SETTLING_FRAMES,
    })
    const down = await lastSampledFrame({ page })
    const topBeforeReturning = await chat.evaluate(element => element.scrollTop)

    for (let step = 0; step < STEPS_PAST_OLDER_PAGE; step++) {
      await scrollChat({
        page,
        chat,
        input: device.input,
        towardHistory: false,
      })
    }

    await nextFrames({
      page,
      count: SETTLING_FRAMES,
    })
    expect(await chat.evaluate(element => element.scrollTop)).toBeGreaterThan(topBeforeReturning)
    const all = await chatLog({
      page,
      label: TITAN_CHAT,
      since: up,
    })
    const readingBack = all.frames.filter(frame => frame.index <= down)
    const readingOn = all.frames.filter(frame => frame.index >= down)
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

test.each([
  DESKTOP,
  PHONE_TOUCH,
  SAFARI_WIDTH,
])(
  'on $device, typing in the composer, an attachment and the keyboard keep the end in view at the end and move nothing while reading back, sending takes the reader to the end, and the composer never leaves the bottom or the page',
  async ({ ...device }) => {
    const {
      page,
      titan,
    } = await openWorkday({
      turns: LIVE_CHAT_HISTORY_TURNS,
      device,
    })
    const chat = conversation({ page })
    const field = composer({ page })
    const editor = await field.elementHandle()
    const resizesForKeyboard = device.viewport?.width === PHONE.width
    const atEnd = await lastSampledFrame({ page })
    await typeComposerLines({
      page,
      device,
      lines: [
        'Ship the release',
        'after the migration',
        'and tell the team',
      ],
    })
    expect(await field.innerText()).toMatch(/Ship the release\s*\n\s*after the migration\s*\n\s*and tell the team/)
    await attachImage({ page })

    if (resizesForKeyboard) {
      await resizeForPhoneKeyboard({ page })
    }

    await nextFrames({
      page,
      count: SETTLING_FRAMES,
    })
    const endLog = await chatLog({
      page,
      label: TITAN_CHAT,
      since: atEnd,
    })
    expect(endLog.frames.length).toBeGreaterThan(SETTLING_FRAMES)
    expect(offEnd({ frames: endLog.frames })).toEqual([])
    expect(endLog.frames.filter(frame => frame.away)).toEqual([])
    expect(blanks({ frames: endLog.frames })).toEqual([])
    expect(endLog.removed).toEqual([])

    for (let step = 0; step < 3; step++) {
      await scrollChat({
        page,
        chat,
        input: device.input,
        towardHistory: true,
      })
    }

    await jumpButton({ page }).waitFor()
    await nextFrames({
      page,
      count: SETTLING_FRAMES,
    })
    const reading = await lastSampledFrame({ page })
    await typeComposerLines({
      page,
      device,
      lines: [
        'and the dashboard numbers',
        'from the weekly report',
      ],
    })
    expect(await field.innerText()).toMatch(/and the dashboard numbers\s*\n\s*from the weekly report/)
    await attachImage({ page })

    if (resizesForKeyboard) {
      await resizeForPhoneKeyboard({ page })
    }

    await nextFrames({
      page,
      count: SETTLING_FRAMES,
    })
    const readingLog = await chatLog({
      page,
      label: TITAN_CHAT,
      since: reading,
    })
    expect(readingLog.frames.length).toBeGreaterThan(SETTLING_FRAMES)
    expect(jumps({
      frames: readingLog.frames,
      direction: 'still',
      compareToFirst: true,
    })).toEqual([])
    expect(readingLog.frames.filter(frame => !frame.away)).toEqual([])
    expect(new Set(readingLog.frames.map(frame => frame.top)).size).toBe(1)
    expect(new Set(readingLog.frames.map(frame => frame.viewportTop)).size).toBe(1)
    expect(blanks({ frames: readingLog.frames })).toEqual([])
    expect(readingLog.removed).toEqual([])

    if (resizesForKeyboard) {
      for (const { frames } of [
        endLog,
        readingLog,
      ]) {
        expect(frames.some(frame => frame.viewportHeight === KEYBOARD_OPEN.height)).toBe(true)
        expect(frames.at(-1)?.viewportHeight).toBe(PHONE.height)
      }
    }

    const turn = holdTurn({
      titan,
      text: 'and the dashboard numbers',
    })
    const sending = await lastSampledFrame({ page })
    await send({
      page,
      device,
    })
    await chat.locator('[data-entry-id][aria-label="You"]').filter({ hasText: 'and the dashboard numbers' })
      .waitFor()
    await chat.getByText('Shipping now.').filter({ visible: true })
      .waitFor()
    await nextFrames({
      page,
      count: SETTLING_FRAMES,
    })
    const heldFrame = await lastSampledFrame({ page })
    turn.release()
    await chat.getByText('The tag is pushed and the release notes are published.').filter({ visible: true })
      .waitFor()
    await nextFrames({
      page,
      count: SETTLING_FRAMES,
    })
    const fullLog = await chatLog({
      page,
      label: TITAN_CHAT,
      since: atEnd,
    })
    const sendFrames = fullLog.frames.filter(frame => frame.index >= sending)
    const reached = sendFrames.findIndex(frame => frame.index <= heldFrame && frame.fromBottom <= 1)
    expect(reached).toBeGreaterThanOrEqual(0)
    expect(offEnd({ frames: sendFrames.slice(reached) })).toEqual([])
    expect(fullLog.removed.filter(entry => entry.frame >= sending)).toEqual([])
    expect(composerBottomChanges({ frames: fullLog.frames })).toEqual([])
    expect(fullLog.removed.filter(entry => entry.id === 'composer')).toEqual([])
    expect(await editor?.evaluate(element => element.isConnected)).toBe(true)
    expect(await field.textContent()).toBe('')
  },
)

async function scrollSlowlyTowardHistory({
  page,
  chat,
  input,
  between,
}: {
  page: Page
  chat: Locator
  input: Input
  between({ step }: { step: number }): Promise<void>
}) {
  const box = await chat.boundingBox()

  if (!box) {
    throw new Error('The chat is not on screen')
  }

  const x = box.x + box.width / 2
  let y = box.y + box.height * 0.2
  const cdp = input === 'touch' ? await page.context().newCDPSession(page) : undefined
  const touch = ({ type }: { type: 'touchStart' | 'touchMove' | 'touchEnd' }) => cdp?.send(
    'Input.dispatchTouchEvent',
    {
      type,
      touchPoints: type === 'touchEnd' ? [] : [
        {
          x,
          y,
        },
      ],
    },
  )

  try {
    if (input === 'wheel') {
      await page.mouse.move(
        x,
        y,
      )
    } else {
      await touch({ type: 'touchStart' })
    }

    for (let step = 1; step <= SLOW_STEPS; step++) {
      const fromEnd = await chat.evaluate(element =>
        element.scrollHeight - element.clientHeight - element.scrollTop)
      const wobbleStaysOffEnd = fromEnd > WOBBLE_PX + END_TOLERANCE_PX
      const wobbles = step % STEPS_BETWEEN_WOBBLES === 0 && wobbleStaysOffEnd

      if (input === 'wheel') {
        const forwardStep = step === 1 ? FIRST_WHEEL_STEP_PX : SLOW_STEP_PX
        const towardHistory = wobbles ? -WOBBLE_PX : forwardStep
        await page.mouse.wheel(
          0,
          -towardHistory,
        )
      } else {
        y += wobbles ? -WOBBLE_PX : SLOW_STEP_PX
        await touch({ type: 'touchMove' })
      }

      await nextFrames({
        page,
        count: 1,
      })
      await between({ step })
    }

    await touch({ type: 'touchEnd' })
  } finally {
    await cdp?.detach()
  }
}

test.each([
  DESKTOP,
  PHONE_TOUCH,
  SAFARI_WIDTH,
].flatMap(device => [
  {
    device,
    titanBusy: false,
    titanDoes: 'with Titan idle',
  },
  {
    device,
    titanBusy: true,
    titanDoes: 'while Titan\'s status keeps changing',
  },
]).filter(({
  device,
  titanBusy,
}) => device.engine !== 'webkit' || titanBusy))(
  'on $device.device, a slow, wobbly scroll up from the end of Titan\'s chat $titanDoes leaves the end at once and the chat never sets its own scroll',
  async ({
    device,
    titanBusy,
  }) => {
    const {
      titan,
      page,
    } = await openWorkday({
      turns: LIVE_CHAT_HISTORY_TURNS,
      device,
    })
    const chat = conversation({ page })
    let rounds = 0

    const startRound = async () => {
      const text = `Status round ${rounds++}.`
      const turn = holdTurn({
        titan,
        text,
      })
      await titan.chat({ text })
      await titanStatus({ page }).waitFor()

      return turn
    }

    let turn = titanBusy ? await startRound() : undefined
    await nextFrames({
      page,
      count: SETTLING_FRAMES,
    })
    const atEnd = await chat.evaluate(element => element.scrollTop)
    const since = await lastSampledFrame({ page })
    let leftEnd = false

    await scrollSlowlyTowardHistory({
      page,
      chat,
      input: device.input,
      between: async ({ step }) => {
        if (!leftEnd) {
          leftEnd = await chat.evaluate(element => element.scrollTop) < atEnd
        }

        if (turn && leftEnd && step % STATUS_CHANGE_STEPS === 0) {
          turn.release()
          await titanStatus({ page }).waitFor({ state: 'detached' })
          turn = await startRound()
        }
      },
    })
    await nextFrames({
      page,
      count: SETTLING_FRAMES,
    })

    const log = await chatLog({
      page,
      label: TITAN_CHAT,
      since,
    })
    const firstReadingFrame = log.frames.find(frame => frame.fromBottom > 0 && frame.top < atEnd)

    if (!firstReadingFrame) {
      throw new Error('The slow scroll never left the end')
    }

    const readingFrames = log.frames.filter(frame => frame.index >= firstReadingFrame.index)
    expect(
      rounds > 2,
      'Titan\'s status changes during the scroll',
    ).toBe(titanBusy)
    expect(readingFrames.length).toBeGreaterThan(SETTLING_FRAMES)
    const earlyAwayFrames = log.frames
      .filter(frame => frame.index < firstReadingFrame.index && frame.away)
    expect(earlyAwayFrames).toEqual([])
    expect(readingFrames.filter(frame => !frame.away)).toEqual([])
    const writesDuringReading = log.scrollWrites.filter(write =>
      write.frame >= firstReadingFrame.index || write.topBeforeWrite < atEnd)
    expect(writesDuringReading).toEqual([])
    expect(blanks({ frames: log.frames })).toEqual([])
    await jumpButton({ page }).waitFor()

    for (let step = 0; step < MOST_STEPS && await jumpButton({ page }).count(); step++) {
      await scrollChat({
        page,
        chat,
        input: device.input,
        towardHistory: false,
      })
    }

    expect(
      await jumpButton({ page }).count(),
      'Scrolling back to the end follows it again',
    ).toBe(0)
    const remaining = await chat.evaluate(element =>
      element.scrollHeight - element.clientHeight - element.scrollTop)
    expect(remaining).toBeLessThanOrEqual(END_TOLERANCE_PX)
  },
)

test.each([
  DESKTOP,
  SAFARI_WIDTH,
])(
  'on $device, a taller viewport near the end keeps reading mode until Jump to latest',
  async ({ ...device }) => {
    const {
      page,
      session,
    } = await openWorkday({
      turns: LIVE_CHAT_HISTORY_TURNS,
      device,
    })
    const chat = conversation({ page })
    await chat.hover()
    await page.mouse.wheel(
      0,
      -FIRST_WHEEL_STEP_PX,
    )
    await jumpButton({ page }).waitFor()
    const readingTop = await chat.evaluate(element => element.scrollTop)
    const viewport = page.viewportSize()
    expect.assert(viewport)
    await page.setViewportSize({
      width: viewport.width,
      height: viewport.height + 64,
    })
    await nextFrames({
      page,
      count: SETTLING_FRAMES,
    })
    const clampedTop = await chat.evaluate(element => element.scrollTop)
    expect(clampedTop).toBeLessThan(readingTop)
    const fromBottom = await chat.evaluate(element =>
      element.scrollHeight - element.clientHeight - element.scrollTop)
    expect(fromBottom).toBeLessThanOrEqual(END_TOLERANCE_PX)
    expect(await jumpButton({ page }).count()).toBe(1)
    await appendRecords({
      session,
      records: [
        {
          type: 'assistant',
          content: 'A reply after the viewport grew.',
        },
      ],
    })
    await chat.getByText('A reply after the viewport grew.').waitFor({ state: 'attached' })
    expect(await chat.evaluate(element => element.scrollTop)).toBe(clampedTop)
    await jumpButton({ page }).click()
    await jumpButton({ page }).waitFor({ state: 'detached' })
  },
)
