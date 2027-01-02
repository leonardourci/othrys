// Runs for: apps/server/chat, apps/web/src/chat
// Holds: samples Titan's chat after animation frames. Replies, status updates and image chips preserve the end or the rows the reader is viewing. Jump to latest and sending from history take the reader to the end. Multiline drafts and attachments preserve the reader's position on desktop, a touch-emulated phone and WebKit at phone width. The two phone-width cases also resize the viewport to simulate opening and closing the keyboard. The composer stays at the bottom and keeps the same editor. Wheel and touch scrolling through older pages check for row movement, skipped rendering and removed messages, with WebKit running the wheel case at phone width. A slow scroll up from the end that wobbles back a pixel now and then keeps visible rows moving with the reader while status changes, and ordinary scrolling back to the end resumes following. Desktop and touch cover idle and changing Titan status, and WebKit covers changing status. The composer does not move while the chat opens and fills, in Chrome and WebKit, on desktop and at phone width. As hundreds of messages arrive, the number of elements stays level, older messages come back in order by scrolling up, a reader who leaves the end meanwhile keeps their place, and a commented message or an open tool call stays.
import { beforeAll, beforeEach, expect, onTestFinished, test } from 'vitest'
import type { Locator, Page } from 'playwright-core'
import { startOthrys, until, type AgentSession, type Titan, type Othrys } from '../setup/othrys.ts'
import { appendRecords, appendToolCalls } from '../setup/transcripts.ts'
import { nextFrames, openTitan } from '../setup/browser/page.ts'
import { blanks, chatLog, composerBottomChanges, jumps, lastSampledFrame, offEnd, recordChatFrames, resetChatLog, scrolledBack } from '../setup/browser/chat-frames.ts'

let othrys: Othrys

beforeAll(async () => {
  othrys = await startOthrys()
})

beforeEach(() => othrys.restart())

const TITAN_CHAT = 'Titan conversation'
const SETTLING_FRAMES = 10
const MIN_POST_ACTION_FRAMES = 2
const PHONE = {
  width: 390,
  height: 844,
}
const KEYBOARD_OPEN = {
  width: 390,
  height: 500,
}
const PAGED_HISTORY_TURNS = 50
const THINKING_REPEATS = 200
const LIVE_CHAT_HISTORY_TURNS = 30
const SCROLL_STEP_PX = 600
const MOST_STEPS = 150
const STEPS_PAST_OLDER_PAGE = 4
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
const LONG_DAY_ROUNDS = 12
const TURNS_PER_ROUND = 30
const ROUNDS_PAST_LETTING_GO = 6
const ROUNDS_TO_LET_GO = 2
const LEVEL_RATIO = 1.3
const ROWS_READ_BACK = 100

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

const historyRecords = ({
  turns,
  from = 0,
}: {
  turns: number
  from?: number
}) => Array.from(
  { length: turns },
  (
    _,
    index,
  ) => index + from,
).map(turn => [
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
])
  .flat()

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
  beforeLoad,
}: {
  turns: number
  device: Device
  beforeLoad?({ page }: { page: Page }): Promise<void>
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
      await beforeLoad?.({ page })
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
  let received: string | undefined
  const turn = othrys.claude.plan({
    titan: titan.id,
    match: ({ text: prompt }) => {
      const matches = prompt.includes(text)

      if (matches) {
        received = prompt
      }

      return matches
    },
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

  return {
    ...turn,
    received: () => received,
  }
}

const imageReply = ({
  session,
  summary = 'The summary follows the image.',
}: {
  session: Parameters<typeof appendRecords>[0]['session']
  summary?: string
}) => appendRecords({
  session,
  records: [
    {
      type: 'assistant',
      content: `Here is the release page:\n\n[image: /tmp/release.png]\n\n${summary}`,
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
  inspect,
}: {
  page: Page
  device: Device
  lines: string[]
  inspect?({ step }: { step: string }): Promise<void>
}) {
  const field = composer({ page })
  const newLineKey = device.touch ? 'Enter' : 'Shift+Enter'

  if (inspect) {
    await inspect({ step: 'before focus action' })
  }

  if (device.touch) {
    await field.tap()
  } else {
    await field.click()
  }

  if (inspect) {
    await inspect({ step: 'after focus action' })
  }

  await field.evaluate(element => {
    const selection = element.ownerDocument.getSelection()
    const draft = element.ownerDocument.createRange()
    draft.selectNodeContents(element)
    draft.collapse(false)
    selection?.removeAllRanges()
    selection?.addRange(draft)
  })

  if (inspect) {
    await inspect({ step: 'after selection reset' })
  }

  const hasDraft = Boolean(await field.textContent())

  for (const [
    index,
    line,
  ] of lines.entries()) {
    if (index > 0 || hasDraft) {
      await page.keyboard.press(newLineKey)

      if (inspect) {
        await inspect({ step: `after new line ${index}` })
      }
    }

    await page.keyboard.type(line)

    if (inspect) {
      await inspect({ step: `after typing line ${index}` })
    }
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
  const chip = chips.nth(attached)
  await chip.waitFor()
  const source = await chip.getAttribute('data-source')

  if (!source) {
    throw new Error('The accepted image has no message token')
  }

  return source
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

test(
  'on a phone, sending follows the end, incoming replies and images keep the reader’s place in history, and Jump to latest returns to the end',
  async () => {
    const device = PHONE_TOUCH
    const {
      titan,
      session,
      page,
    } = await openWorkday({
      turns: LIVE_CHAT_HISTORY_TURNS,
      device,
    })
    const chat = conversation({ page })

    {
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
    }

    {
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
      await imageReply({
        session,
        summary: 'The reading summary follows the image.',
      })
      await chat.getByText('The reading summary follows the image.').waitFor({ state: 'attached' })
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

      await jumpButton({ page }).tap()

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
    }
  },
)

test.each([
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
    const firstImage = await attachImage({ page })

    await resizeForPhoneKeyboard({ page })
    await page.keyboard.type('Ready to ship.')
    expect(await field.innerText()).toMatch(/and tell the team\s+Image 1\s+Ready to ship\.\s*$/)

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
      inspect: async ({ step }) => {
        const state = await field.evaluate(element => {
          const doc = element.ownerDocument
          const box = element.getBoundingClientRect()
          const x = (Math.max(
            0,
            box.left,
          ) + Math.min(
            innerWidth,
            box.right,
          )) / 2
          const y = (Math.max(
            0,
            box.top,
          ) + Math.min(
            innerHeight,
            box.bottom,
          )) / 2
          const target = doc.elementFromPoint(
            x,
            y,
          )
          const button = target?.closest('button')
          const active = doc.activeElement
          const selection = doc.getSelection()

          return {
            text: element.textContent,
            connected: element.isConnected,
            focused: active === element,
            active: {
              tag: active?.tagName,
              role: active?.getAttribute('role'),
              label: active?.getAttribute('aria-label'),
              buttonText: active?.matches('button') ? active.textContent?.slice(
                0,
                80,
              ) : undefined,
            },
            center: {
              x,
              y,
              tag: target?.tagName,
              buttonLabel: button?.getAttribute('aria-label'),
              buttonText: button?.textContent?.slice(
                0,
                80,
              ),
            },
            selection: {
              anchorInField: selection?.anchorNode ? element.contains(selection.anchorNode) : false,
              focusInField: selection?.focusNode ? element.contains(selection.focusNode) : false,
              anchorOffset: selection?.anchorOffset,
              focusOffset: selection?.focusOffset,
            },
            dialogs: [...doc.querySelectorAll('[role=dialog], dialog')]
              .filter(dialog => dialog.getClientRects().length)
              .map(dialog => ({
                label: dialog.getAttribute('aria-label'),
                heading: dialog.querySelector('h1, h2, [role=heading]')?.textContent,
                imageControls: Boolean(dialog.querySelector('[role=group][aria-label="Image zoom and pan"]')),
                buttons: [...dialog.querySelectorAll('button')].map(control => ({
                  label: control.getAttribute('aria-label'),
                  text: control.textContent?.slice(
                    0,
                    80,
                  ),
                  focused: control === active,
                })),
              })),
          }
        })
        console.info(
          'RESIZE_TYPING_STATE',
          JSON.stringify({
            device: device.device,
            step,
            ...state,
          }),
        )
      },
    })
    expect(await field.innerText()).toMatch(/and the dashboard numbers\s*\n\s*from the weekly report/)
    const secondImage = await attachImage({ page })

    await resizeForPhoneKeyboard({ page })
    await page.keyboard.type('Keep the report.')
    expect(await field.innerText()).toMatch(/from the weekly report\s+Image 2\s+Keep the report\.\s*$/)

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

    for (const { frames } of [
      endLog,
      readingLog,
    ]) {
      expect(frames.some(frame => frame.viewportHeight === KEYBOARD_OPEN.height)).toBe(true)
      expect(frames.at(-1)?.viewportHeight).toBe(PHONE.height)
    }

    expect(await field.innerText()).toMatch(/Ship the release\s*\n\s*after the migration\s*\n\s*and tell the team\s+Image 1\s+Ready to ship\.\s*\n\s*and the dashboard numbers\s*\n\s*from the weekly report\s+Image 2\s+Keep the report\./)
    const images = await field.locator('[data-source^="[image: "]').all()
    const imageSources = await Promise.all(images.map(image => image.getAttribute('data-source')))
    expect(imageSources).toEqual([
      firstImage,
      secondImage,
    ])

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
    const received = turn.received()
    const sentImages = received?.match(/Ship the release\s*\n\s*after the migration\s*\n\s*and tell the team\s+(\[image: [^\]\n]+\])\s+Ready to ship\.\s*\n\s*and the dashboard numbers\s*\n\s*from the weekly report\s+(\[image: [^\]\n]+\])\s+Keep the report\./)
    expect(sentImages?.[1]).toBe(firstImage)
    expect(sentImages?.[2]).toBe(secondImage)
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
])(
  'on $device, a slow, wobbly scroll up from the end of Titan\'s chat moves visible rows with the reader while status changes, and scrolling back down resumes following',
  async ({ ...device }) => {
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

    let turn = await startRound()
    await nextFrames({
      page,
      count: SETTLING_FRAMES,
    })
    const atEnd = await chat.evaluate(element => element.scrollTop)
    await resetChatLog({ page })
    let leftEnd = false

    await scrollSlowlyTowardHistory({
      page,
      chat,
      input: device.input,
      between: async ({ step }) => {
        if (!leftEnd) {
          leftEnd = await chat.evaluate(element => element.scrollTop) < atEnd
        }

        if (leftEnd && step % STATUS_CHANGE_STEPS === 0) {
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
    })
    const firstReadingFrame = log.frames.find(frame => frame.fromBottom > 0 && frame.top < atEnd)

    if (!firstReadingFrame) {
      throw new Error('The slow scroll never left the end')
    }

    const readingFrames = log.frames.filter(frame => frame.index >= firstReadingFrame.index)
    expect(
      rounds,
      'Titan\'s status changes during the scroll',
    ).toBeGreaterThan(2)
    expect(readingFrames.length).toBeGreaterThan(SETTLING_FRAMES)
    const earlyAwayFrames = log.frames
      .filter(frame => frame.index < firstReadingFrame.index && frame.away)
    expect(earlyAwayFrames).toEqual([])
    expect(readingFrames.filter(frame => !frame.away)).toEqual([])
    const framesWithoutSharedRows = readingFrames.slice(1).filter((
      frame,
      index,
    ) => {
      const previous = readingFrames[index]

      return !frame.rows.some(row => previous?.rows.some(earlier => earlier.id === row.id))
    })
    expect(framesWithoutSharedRows).toEqual([])
    expect(jumps({
      frames: readingFrames,
      direction: 'up',
    })).toEqual([])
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
  PHONE_TOUCH,
  SAFARI_WIDTH,
  {
    ...SAFARI_WIDTH,
    device: 'WebKit on desktop',
    viewport: undefined,
  },
])(
  'on $device, the composer does not move by a pixel while Titan\'s chat opens and fills, and the browser reports no size that changed while it was measured',
  async ({ ...device }) => {
    const { page } = await openWorkday({
      turns: LIVE_CHAT_HISTORY_TURNS,
      device,
      beforeLoad: async ({ page }) => {
        await page.addInitScript(() => {
          const boxes = new Set<string>()
          const notices: string[] = []
          Object.assign(
            window,
            {
              composerBoxes: boxes,
              sizeNotices: notices,
            },
          )
          addEventListener(
            'error',
            ({ message }) => notices.push(message),
          )

          const sample = () => {
            const box = document.querySelector('[data-titan-workspace][data-active=true] [aria-label="Reply to Titan"]')
              ?.getBoundingClientRect()

            if (box?.width) {
              boxes.add(JSON.stringify(box))
            }

            requestAnimationFrame(sample)
          }

          sample()
        })
      },
    })
    const seen = await page.evaluate(() => {
      const {
        composerBoxes,
        sizeNotices,
      } = window as unknown as {
        composerBoxes: Set<string>
        sizeNotices: string[]
      }

      return {
        boxes: [...composerBoxes],
        notices: sizeNotices,
      }
    })
    expect(
      seen.boxes,
      seen.boxes.join(' then '),
    ).toHaveLength(1)
    expect(seen.notices).toEqual([])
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

test(
  'a reader who goes to the end stays there when something above shrinks before the browser reports the scroll',
  async () => {
    const { page } = await openWorkday({
      turns: LIVE_CHAT_HISTORY_TURNS,
      device: DESKTOP,
    })
    const chat = conversation({ page })
    await chat.hover()
    await page.mouse.wheel(
      0,
      -SCROLL_STEP_PX,
    )
    await jumpButton({ page }).waitFor()
    const taller = chat.locator('[data-entry-id]').first()
    await taller.evaluate(row => row.style.setProperty(
      'margin-bottom',
      '40px',
    ))
    await nextFrames({
      page,
      count: SETTLING_FRAMES,
    })
    await taller.evaluate(row => {
      const messages = row.closest('.chat-messages')!
      messages.scrollTop = messages.scrollHeight
      row.style.removeProperty('margin-bottom')
      document.dispatchEvent(new Event('selectionchange'))
    })
    await jumpButton({ page }).waitFor({ state: 'detached' })
    const fromEnd = await chat.evaluate(element =>
      element.scrollHeight - element.clientHeight - element.scrollTop)
    expect(fromEnd).toBeLessThanOrEqual(END_TOLERANCE_PX)
  },
)

const answersShown = async ({ chat }: { chat: Locator }) => {
  const texts = await chat.locator('[data-entry-id]').allInnerTexts()

  return texts.flatMap(text => /^Answer (\d+)\./.exec(text)?.[1] ?? []).map(Number)
}

const elementsIn = ({ chat }: { chat: Locator }) => chat.evaluate(element => element.querySelectorAll('*').length)

async function chatLogAfterAction({
  page,
  since,
}: {
  page: Page
  since: number
}) {
  await until({
    what: 'painted chat frames after the action',
    check: async () => {
      const { frames } = await chatLog({
        page,
        label: TITAN_CHAT,
        since,
      })

      return frames.filter(frame => frame.index > since).length >= MIN_POST_ACTION_FRAMES
    },
  })

  return chatLog({
    page,
    label: TITAN_CHAT,
    since,
  })
}

async function addRounds({
  session,
  chat,
  from,
  rounds,
  after,
}: {
  session: AgentSession
  chat: Locator
  from: number
  rounds: number
  after?(): Promise<void>
}) {
  for (let round = 0; round < rounds; round++) {
    const first = from + round * TURNS_PER_ROUND
    await appendRecords({
      session,
      records: historyRecords({
        from: first,
        turns: TURNS_PER_ROUND,
      }),
    })
    await chat.getByText(`Answer ${first + TURNS_PER_ROUND - 1}.`).waitFor({ state: 'attached' })
    await after?.()
  }
}

test.each([
  DESKTOP,
  SAFARI_WIDTH,
])(
  'on $device, a chat left open keeps a level number of elements as hundreds of messages arrive, and scrolling up brings the older ones back in order without moving a row',
  async ({ ...device }) => {
    const {
      page,
      session,
    } = await openWorkday({
      turns: TURNS_PER_ROUND,
      device,
    })
    const chat = conversation({ page })
    const atEnd = await lastSampledFrame({ page })
    const elements: number[] = []
    await addRounds({
      session,
      chat,
      from: TURNS_PER_ROUND,
      rounds: LONG_DAY_ROUNDS,
      after: async () => {
        elements.push(await elementsIn({ chat }))
      },
    })
    const firstHalf = elements.slice(
      0,
      LONG_DAY_ROUNDS / 2,
    )
    const secondHalf = elements.slice(LONG_DAY_ROUNDS / 2)
    expect(
      Math.max(...secondHalf),
      elements.join(', '),
    ).toBeLessThan(Math.max(...firstHalf) * LEVEL_RATIO)
    await nextFrames({
      page,
      count: SETTLING_FRAMES,
    })
    const waiting = await chatLogAfterAction({
      page,
      since: atEnd,
    })
    expect(offEnd({ frames: waiting.frames })).toEqual([])
    expect(waiting.frames.filter(frame => frame.away)).toEqual([])
    expect(blanks({ frames: waiting.frames })).toEqual([])

    const rowsToReach = await loadedRows({ chat }) + ROWS_READ_BACK
    const [oldestAtEnd] = await answersShown({ chat })
    const reading = await lastSampledFrame({ page })

    for (let step = 0; step < MOST_STEPS && await loadedRows({ chat }) < rowsToReach; step++) {
      await scrollChat({
        page,
        chat,
        input: device.input,
        towardHistory: true,
      })
    }

    const answers = await answersShown({ chat })
    expect(answers[0]).toBeLessThan(oldestAtEnd!)
    expect(answers).toEqual(answers.map((
      _,
      index,
    ) => answers[0]! + index))
    const readBack = await chatLogAfterAction({
      page,
      since: reading,
    })
    expect(jumps({
      frames: readBack.frames,
      direction: 'up',
    })).toEqual([])
    expect(scrolledBack({
      frames: readBack.frames,
      direction: 'up',
    })).toEqual([])
    expect(blanks({ frames: readBack.frames })).toEqual([])
    expect(readBack.removed).toEqual([])

    const rowsRead = await loadedRows({ chat })
    await jumpButton({ page }).click()
    await expect.poll(() => loadedRows({ chat })).toBeLessThan(rowsRead - ROWS_READ_BACK / 2)
    await nextFrames({
      page,
      count: SETTLING_FRAMES,
    })
    expect(await jumpButton({ page }).count()).toBe(0)
    const remaining = await chat.evaluate(element =>
      element.scrollHeight - element.clientHeight - element.scrollTop)
    expect(remaining).toBeLessThanOrEqual(END_TOLERANCE_PX)
  },
)

test(
  'a reader who scrolls up while the older messages are on their way out keeps every row on screen where it is',
  async () => {
    const held: (() => void)[] = []
    let letGoRead: string | undefined
    let armed = false
    const {
      page,
      session,
    } = await openWorkday({
      turns: TURNS_PER_ROUND,
      device: DESKTOP,
      beforeLoad: ({ page }) => page.routeWebSocket(
        /\/ws(\?|$)/,
        socket => {
          const server = socket.connectToServer()
          socket.onMessage(message => {
            const sent = JSON.parse(String(message)) as {
              id?: string
              name?: string
              args?: string[]
            }

            if (armed && sent.name === 'thread' && sent.args?.[1] === '--retain') {
              letGoRead ??= sent.id
            }

            server.send(message)
          })
          server.onMessage(message => {
            const { id } = JSON.parse(String(message)) as { id?: string }

            if (held.length || (letGoRead !== undefined && id === letGoRead)) {
              held.push(() => socket.send(message))
            } else {
              socket.send(message)
            }
          })
        },
      ),
    })
    const chat = conversation({ page })
    armed = true

    for (let round = 1; !held.length && round <= LONG_DAY_ROUNDS; round++) {
      await addRounds({
        session,
        chat,
        from: round * TURNS_PER_ROUND,
        rounds: 1,
      })
      await nextFrames({
        page,
        count: SETTLING_FRAMES,
      })
    }

    expect(held.length).toBeGreaterThan(0)

    for (let step = 0; step < 3; step++) {
      await scrollChat({
        page,
        chat,
        input: DESKTOP.input,
        towardHistory: true,
      })
    }

    await jumpButton({ page }).waitFor()
    const rows = await loadedRows({ chat })
    const reading = await lastSampledFrame({ page })
    held.splice(0).forEach(release => release())
    await expect.poll(() => loadedRows({ chat })).toBeLessThan(rows)
    await nextFrames({
      page,
      count: SETTLING_FRAMES,
    })
    const { frames } = await chatLogAfterAction({
      page,
      since: reading,
    })
    expect(jumps({
      frames,
      direction: 'still',
      compareToFirst: true,
    })).toEqual([])
    expect(frames.filter(frame => !frame.away)).toEqual([])
  },
)

test(
  'a message with a comment on it stays in the chat with its comment until the comment is gone',
  async () => {
    const {
      page,
      session,
    } = await openWorkday({
      turns: TURNS_PER_ROUND,
      device: DESKTOP,
    })
    const chat = conversation({ page })
    const commented = chat.getByText(`Answer ${TURNS_PER_ROUND - 1}.`)
    await commented.click({ clickCount: 3 })
    await workspace({ page }).getByRole(
      'button',
      {
        name: 'Comment on selection',
        exact: true,
      },
    )
      .click()
    await page.keyboard.type('Say which release')
    const comment = chat.getByRole(
      'group',
      { name: 'Comment 1' },
    )
    const card = await comment.elementHandle()
    await composer({ page }).click()

    if (await jumpButton({ page }).count()) {
      await jumpButton({ page }).click()
    }

    await addRounds({
      session,
      chat,
      from: TURNS_PER_ROUND,
      rounds: ROUNDS_PAST_LETTING_GO,
    })
    expect(await card?.evaluate(element => element.isConnected)).toBe(true)
    expect(await comment.textContent()).toContain('Say which release')

    await comment.getByRole(
      'button',
      { name: 'Remove comment' },
    ).evaluate(button => (button as HTMLElement).click())
    await comment.waitFor({ state: 'detached' })
    await composer({ page }).click()

    if (await jumpButton({ page }).count()) {
      await jumpButton({ page }).click()
    }

    await addRounds({
      session,
      chat,
      from: TURNS_PER_ROUND * (ROUNDS_PAST_LETTING_GO + 1),
      rounds: ROUNDS_TO_LET_GO,
    })
    await expect.poll(() => commented.count()).toBe(0)
  },
)

test(
  'in a task\'s chat, an open tool call stays open and on the page as hundreds of messages arrive, and leaves once it is closed',
  async () => {
    const titan = await othrys.titan()

    const setFocusMode = ({ on }: { on: boolean }) => titan.owner({
      args: [
        'settings',
        'set',
        '--json',
        JSON.stringify({ focusMode: on }),
      ],
    })

    await setFocusMode({ on: false })
    onTestFinished(async () => {
      await setFocusMode({ on: true })
    })
    const { worker } = await titan.startTask({ key: 'tools' })
    await appendToolCalls({
      session: worker,
      tools: 1,
    })
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      reducedMotion: true,
    })
    await workspace({ page }).locator('[data-task]')
      .getByText(
        'Task tools',
        { exact: true },
      )
      .click()
    const chat = page.getByRole(
      'region',
      { name: 'Task tools conversation' },
    )
    const progress = chat.getByText(/^Worker’s progress · \d+ updates?$/)
    await progress.click()
    const tool = chat.getByText(
      'Running a command',
      { exact: true },
    )
    const input = chat.getByRole(
      'group',
      { name: 'Input' },
    )
    await tool.click()
    await input.waitFor()
    const jump = chat.locator('..').getByRole(
      'button',
      { name: 'Jump to latest' },
    )

    if (await jump.count()) {
      await jump.click()
    }

    await addRounds({
      session: worker,
      chat,
      from: 0,
      rounds: ROUNDS_PAST_LETTING_GO,
    })
    expect(await input.innerText()).toContain('echo 0')

    await tool.click()
    await input.waitFor({ state: 'hidden' })
    await progress.click()

    if (await jump.count()) {
      await jump.click()
    }

    await addRounds({
      session: worker,
      chat,
      from: TURNS_PER_ROUND * ROUNDS_PAST_LETTING_GO,
      rounds: ROUNDS_TO_LET_GO,
    })
    await expect.poll(() => tool.count()).toBe(0)
  },
)
