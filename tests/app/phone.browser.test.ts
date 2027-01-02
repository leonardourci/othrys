// Runs for: apps/server/pauses, apps/web/src/chat, apps/web/src/pauses, apps/web/src/tasks
// Holds: in Chromium and WebKit on a touch phone, the chat fills the screen under the top bar, nothing scrolls sideways, and the nav sheet opens each project's row on the rows screen even when it was closed. A card shows its agent beside the actions button, in its row and open, and a long task name in a message wraps like the text around it. In WebKit at 320, 375 and 390px, the working bar stays on one line: the status label stays whole, the action ends at its task with the verb uncut, the queued updates show as a count while screen readers still hear them in words, and a long tool name is cut short. A wide screen shows the whole action and no count. At 320px an error, a notice and the connection status stay inside the screen on the chat and the rows, with 44px dismiss buttons.
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Locator, Page } from 'playwright-core'
import { beforeAll, beforeEach, expect, onTestFinished, test } from 'vitest'
import { startOthrys, until, type Othrys, type Titan } from '../setup/othrys.ts'
import { columnOf } from '../setup/settings-file.ts'
import { appendRecords } from '../setup/transcripts.ts'
import { workerLine } from '../setup/worker-log.ts'
import { nextFrames, openTitan } from '../setup/browser/page.ts'

const PHONE = {
  width: 390,
  height: 844,
}
const NARROW_PHONE = {
  width: 320,
  height: 640,
}
const TAP_TARGET = 44
const PHONE_WIDTHS = [
  320,
  375,
  390,
]
const CHAT_WIDTHS = [
  360,
  390,
]
const COMPUTER_WIDTHS = [
  880,
  1440,
]
const LONG_WORD = 'unbroken'.repeat(12)
const WIDE_ROW = `| ${`${LONG_WORD} | `.repeat(4)}`
const WIDE_TEXT = `${LONG_WORD}\n\n\`\`\`text\n${LONG_WORD}\n\`\`\`\n\n${WIDE_ROW}\n|${' --- |'.repeat(4)}\n${WIDE_ROW}`.trim()
const OWN_SCROLL = '.code-block pre, .markdown-table'
const SWIPE_XS = [
  300,
  260,
  220,
  180,
  140,
]
const HOLD_FRAMES = 10
const WIDE_SCREEN_WIDTH = 1440
const ONE_LINE_HEIGHT = 24
const SUBPIXEL = 1
const READABLE_TASK_WIDTH = 24
const GEOMETRY_CAPTURE_TIMEOUT_MS = 1_000
const ENGINES = [
  'chromium',
  'webkit',
] as const

let othrys: Othrys

beforeAll(async () => {
  othrys = await startOthrys({
    upgradeRoot: join(
      tmpdir(),
      LONG_WORD,
    ),
  })
})
beforeEach(() => othrys.restart())

async function titanWithTasks({ project }: { project: string }) {
  const titan = await othrys.titan()
  const folder = titan.folder({ name: project })
  await titan.owner({
    args: [
      'project',
      'add',
      folder,
    ],
  })

  for (const key of [
    `${project}-first`,
    `${project}-second`,
  ]) {
    await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--key',
        key,
        '--title',
        `${key} ${LONG_WORD}`,
        '--brief',
        WIDE_TEXT,
        '--project',
        folder,
      ],
    })
  }

  return {
    titan,
    folder,
  }
}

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

const sideways = ({ page }: { page: Page }) => page.evaluate(
  ownScroll => ({
    page: document.documentElement.scrollWidth - innerWidth,
    scrollers: [...document.querySelectorAll('*')].filter(element => {
      const overflow = getComputedStyle(element).overflowX

      return !element.matches(ownScroll) && (overflow === 'auto' || overflow === 'scroll') && element.scrollWidth > element.clientWidth + 1
    }).length,
  }),
  OWN_SCROLL,
)

const scrolledSideways = ({ page }: { page: Page }) => page.evaluate(
  ownScroll => [...document.querySelectorAll('*')]
    .filter(element => element.scrollLeft && !element.matches(ownScroll))
    .map(element => `${element.className} ${element.scrollLeft}`),
  OWN_SCROLL,
)

async function swipeSideways({
  page,
  target,
}: {
  page: Page
  target: Locator
}) {
  await target.evaluate(element => element.scrollIntoView({ block: 'center' }))
  await nextFrames({
    page,
    count: 2,
  })
  const bounds = (await target.boundingBox())!
  const session = await page.context().newCDPSession(page)
  const y = bounds.y + bounds.height / 2
  const touch = ({
    type,
    x,
  }: {
    type: 'touchStart' | 'touchMove' | 'touchEnd'
    x?: number
  }) => session.send(
    'Input.dispatchTouchEvent',
    {
      type,
      touchPoints: x === undefined ? [] : [
        {
          x,
          y,
        },
      ],
    },
  )
  await touch({
    type: 'touchStart',
    x: SWIPE_XS[0],
  })

  for (const x of SWIPE_XS.slice(1)) {
    await touch({
      type: 'touchMove',
      x,
    })
    await nextFrames({
      page,
      count: 1,
    })
  }

  // A finger lifted while moving starts a fling, and the next tap would only stop it.
  await nextFrames({
    page,
    count: HOLD_FRAMES,
  })
  await touch({ type: 'touchEnd' })
  await session.detach()
}

async function onlyWideBoxesMove({
  page,
  text,
  within,
}: {
  page: Page
  text: Locator
  within: Locator
}) {
  for (const width of CHAT_WIDTHS) {
    await page.setViewportSize({
      width,
      height: PHONE.height,
    })
    await expect(sideways({ page })).resolves.toEqual({
      page: 0,
      scrollers: 0,
    })

    for (const selector of OWN_SCROLL.split(', ')) {
      const own = within.locator(selector).first()
      await expect.poll(() => own.evaluate(element => {
        element.scrollLeft = 100
        const moved = element.scrollLeft > 0
        element.scrollLeft = 0

        return moved
      })).toBe(true)
    }

    // Playwright can send a real swipe only to Chromium.
    if (page.context().browser()!.browserType()
      .name() !== 'chromium') {
      continue
    }

    await nextFrames({
      page,
      count: 2,
    })
    const before = await scrolledSideways({ page })
    await swipeSideways({
      page,
      target: text,
    })

    for (const selector of OWN_SCROLL.split(', ')) {
      const own = within.locator(selector).first()
      await own.evaluate(element => element.scrollLeft = 0)
      await swipeSideways({
        page,
        target: own,
      })
      await until({
        what: `${selector} to scroll inside its own box at ${width}px`,
        check: () => own.evaluate(element => element.scrollLeft > 0),
      })
    }

    expect(await scrolledSideways({ page })).toEqual(before)
  }
}

const titanShowingTools = async () => {
  const titan = await othrys.titan()
  await titan.owner({
    args: [
      'view',
      'set',
      '--json',
      JSON.stringify({ focusMode: false }),
    ],
  })

  return titan
}

const openWorkingBar = async ({ titan }: { titan: Titan }) => {
  const page = await openTitan({
    port: othrys.port(),
    titanId: titan.id,
    engine: 'webkit',
    viewport: PHONE,
    touch: true,
    reducedMotion: true,
  })

  return {
    page,
    bar: page.locator(`[data-titan-workspace="${titan.id}"] .titan-chat .chat-running-status`),
  }
}

const fitsOneLine = async ({ bar }: { bar: Locator }) => {
  const space = await bar.evaluate(row => ({
    height: row.getBoundingClientRect().height,
    pastScreen: row.getBoundingClientRect().right - innerWidth,
    overflow: row.scrollWidth - row.clientWidth,
  }))

  const oneLine = space.height > 0 && space.height <= ONE_LINE_HEIGHT
  const onScreen = space.pastScreen <= SUBPIXEL
  const nothingOverflows = space.overflow <= SUBPIXEL

  return oneLine && onScreen && nothingOverflows
}

for (const engine of ENGINES) {
  test(
    `${engine} phone: the chat fills the screen under the top bar, only wide code and tables scroll sideways, on a computer too, and the sheet opens each project's row in the rows screen, even when the row was closed`,
    async () => {
      const {
        titan,
        folder,
      } = await titanWithTasks({ project: `orbit-${engine}` })
      await titan.owner({
        args: [
          'view',
          'set',
          '--json',
          JSON.stringify({
            workspace: {
              collapsed: true,
              chatCollapsed: true,
              foldedProjects: { [columnOf({ path: folder })!]: true },
            },
          }),
        ],
      })
      await titan.owner({
        args: [
          'titan',
          'send',
          '--text',
          '/upgrade',
        ],
      })
      const turn = othrys.claude.plan({
        titan: titan.id,
        match: ({ text }) => text.includes(LONG_WORD),
        hold: true,
      })
      onTestFinished(() => turn.release())
      await titan.chat({ text: WIDE_TEXT })
      await titan.owner({
        args: [
          'send',
          '--queue',
          '--text',
          LONG_WORD,
        ],
      })
      const page = await openTitan({
        port: othrys.port(),
        titanId: titan.id,
        engine,
        viewport: PHONE,
        touch: true,
      })
      const workspace = page.locator(`[data-titan-workspace="${titan.id}"]`)
      const header = page.locator('header[aria-label="Othrys navigation"]')
      const messages = workspace.locator('.chat-messages')
      await messages.waitFor()
      const bar = await box({ target: header })

      await until({
        what: 'messages to start under the top bar and fill the width',
        check: async () => {
          const list = await box({ target: messages })

          return list.top === bar.top + bar.height && list.left === 0 && list.width === PHONE.width
        },
      })
      expect(await workspace.locator('.titan-head').count()).toBe(0)
      await workspace.getByRole(
        'list',
        { name: 'Queued messages' },
      ).waitFor()
      const upgrade = messages.locator('.upgrade-row').filter({ hasText: LONG_WORD })
      await upgrade.waitFor()
      await onlyWideBoxesMove({
        page,
        text: upgrade,
        within: messages,
      })

      await header.getByRole(
        'button',
        { name: 'open navigation' },
      ).tap()
      const sheet = page.getByRole(
        'dialog',
        { name: 'Navigation' },
      )
      await sheet.getByRole(
        'button',
        { name: new RegExp(`^orbit-${engine}`) },
      ).tap()
      const column = workspace.locator(`[data-column="${columnOf({ path: folder })}"]`)
      const rows = workspace.locator('.project-rows')
      await until({
        what: 'the rows to fill the screen with the project open in view',
        check: async () => {
          const list = await box({ target: rows })
          const shown = await box({ target: column })

          return list.left === 0 && list.width === PHONE.width && shown.top >= list.top
            && shown.top < list.top + list.height && await column.getAttribute('data-open') === 'true'
        },
      })
      await expect(sideways({ page })).resolves.toEqual({
        page: 0,
        scrollers: 0,
      })
      await column.locator('.card-open').first()
        .tap()
      const card = page.locator('[data-floating-card]')
      const title = card.locator('.card-open')
      await title.waitFor()
      await onlyWideBoxesMove({
        page,
        text: title,
        within: card,
      })

      for (const width of CHAT_WIDTHS) {
        await page.setViewportSize({
          width,
          height: PHONE.height,
        })
        expect(await title.evaluate(element => element.scrollWidth - element.clientWidth)).toBe(0)
      }

      for (const width of COMPUTER_WIDTHS) {
        await page.setViewportSize({
          width,
          height: PHONE.height,
        })
        await until({
          what: `the card title to fit at ${width}px`,
          check: () => title.evaluate(({
            clientWidth,
            scrollWidth,
          }) => clientWidth > 0 && scrollWidth === clientWidth),
        })
      }

      await page.setViewportSize(PHONE)

      await card.getByRole(
        'button',
        { name: 'Close' },
      ).tap()
      await card.waitFor({ state: 'hidden' })
      await expect(column.getByRole(
        'button',
        {
          name: `orbit-${engine}`,
          exact: true,
        },
      ).getAttribute('aria-expanded')).resolves.toBe('true')

      await header.getByRole(
        'button',
        { name: 'open navigation' },
      ).tap()
      await sheet.getByRole(
        'button',
        { name: 'Chat' },
      ).tap()
      await until({
        what: 'the chat to come back',
        check: async () => (await box({ target: messages })).left === 0,
      })

      for (const width of COMPUTER_WIDTHS) {
        await page.setViewportSize({
          width,
          height: PHONE.height,
        })
        await until({
          what: `the chat to be as wide as its box at ${width}px`,
          check: () => messages.evaluate(({
            clientWidth,
            scrollWidth,
          }) => clientWidth > 0 && scrollWidth === clientWidth),
        })
      }
    },
  )
}

test(
  'webkit phone: the working bar keeps actions, task names, update counts and long tool names on one line, with full actions and no count on a wide screen',
  async () => {
    const titan = await titanShowingTools()
    const key = 'observability-dashboard-rework'
    await titan.startTask({
      key,
      harness: 'codex',
    })
    const first = othrys.claude.plan({
      titan: titan.id,
      match: ({ text }) => text.includes('Hold the first turn'),
      hold: true,
    })
    const send = {
      id: 'phone_bar_send',
      name: 'Bash',
      input: { command: `othrys send --task ${key} --text "Rerun the export"` },
    }
    const reading = othrys.claude.plan({
      titan: titan.id,
      match: ({ text }) => text.includes('Need the SFTP password'),
      tool: send,
      hold: true,
    })
    const longTool = othrys.claude.plan({
      titan: titan.id,
      match: ({ text }) => text.includes('Run the long tool'),
      tool: {
        id: 'phone_bar_long',
        name: 'mcp__observability_warehouse_for_every_quarterly_dashboard__read',
        input: {},
      },
      hold: true,
    })

    let failureBar: Locator | undefined

    try {
      const session = await titan.chat({ text: 'Hold the first turn' })
      await workerLine({
        titan,
        key,
        line: 'blocked: Need the SFTP password',
      })
      first.release()
      await until({
        what: 'Titan to take the update',
        check: () => session.received.length === 2,
      })
      await appendRecords({
        session,
        records: [
          {
            type: 'assistant',
            content: [
              {
                type: 'tool_use',
                ...send,
              },
            ],
          },
        ],
      })
      const {
        page,
        bar,
      } = await openWorkingBar({ titan })
      failureBar = bar
      const afterTask = '’s worker'
      const updateCount = /^\+\d+$/
      await bar.locator('.task-reference-title').waitFor()
      await until({
        what: 'screen readers to hear the queued updates in words',
        check: async () => /Reading \d+ updates?/.test(await bar.ariaSnapshot()),
      })

      for (const width of PHONE_WIDTHS) {
        await page.setViewportSize({
          width,
          height: PHONE.height,
        })
        await until({
          what: `the working bar on one line at ${width}px`,
          check: () => fitsOneLine({ bar }),
        })
        await bar.locator('.action-words').first()
          .waitFor({ state: 'visible' })
        await until({
          what: `the action's verb uncut at ${width}px`,
          check: () => bar.locator('.action-words').first()
            .evaluate(
              (
                words,
                slack,
              ) => words.scrollWidth <= words.clientWidth + slack,
              SUBPIXEL,
            ),
        })
        await bar.getByText(afterTask).waitFor({ state: 'hidden' })
        await until({
          what: `the task name readable at ${width}px`,
          check: async () => {
            const task = await bar.locator('.task-reference-title').boundingBox()

            return task !== null && task.width >= READABLE_TASK_WIDTH
          },
        })
        await bar.getByText(updateCount).waitFor()
      }

      await page.setViewportSize({
        width: WIDE_SCREEN_WIDTH,
        height: PHONE.height,
      })
      await bar.getByText(afterTask).waitFor()
      await bar.getByText(updateCount).waitFor({ state: 'hidden' })
      reading.release()
      await bar.getByText(afterTask).waitFor({ state: 'hidden' })
      await titan.chat({ text: 'Run the long tool' })
      const toolLabel = bar.getByText(/^Using Observability/)
      await toolLabel.waitFor({ state: 'visible' })

      for (const width of PHONE_WIDTHS) {
        await page.setViewportSize({
          width,
          height: PHONE.height,
        })
        await toolLabel.waitFor({ state: 'visible' })
        await until({
          what: `a visible long tool name on one line at ${width}px`,
          check: () => fitsOneLine({ bar }),
        })
      }
    } catch (error) {
      if (failureBar) {
        const geometry = await failureBar.evaluate(
          row => {
            const boxes = []

            for (let element: Element | null = row; element; element = element.parentElement) {
              boxes.push({
                tag: element.tagName,
                class: element.className,
                box: element.getBoundingClientRect().toJSON(),
                clientWidth: element.clientWidth,
                scrollWidth: element.scrollWidth,
                scrollLeft: element.scrollLeft,
              })
            }

            return {
              viewport: {
                width: innerWidth,
                height: innerHeight,
              },
              boxes,
            }
          },
          undefined,
          { timeout: GEOMETRY_CAPTURE_TIMEOUT_MS },
        )
          .catch(captureError => ({ captureError: String(captureError) }))
        console.error(
          'Working bar geometry:',
          JSON.stringify(
            geometry,
            null,
            2,
          ),
        )
      }

      throw error
    } finally {
      first.release()
      reading.release()
      longTool.release()
    }
  },
)

test(
  'phone: a long task name in a message wraps like the text around it, with the punctuation after it on its last line',
  async () => {
    const titan = await othrys.titan()
    const title = 'Write the bring-a-friend and one-account-per-person design'
    await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--title',
        title,
      ],
    })
    othrys.claude.plan({
      titan: titan.id,
      text: 'What waits?',
      reply: `Waiting for you:\n\n- ${title}: at sign-up or at the first payment?`,
    })
    await titan.chat({ text: 'What waits?' })
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      engine: 'chromium',
      viewport: PHONE,
      touch: true,
      reducedMotion: true,
    })
    const name = page.locator('.titan-chat li .task-reference-title')
    await name.waitFor()
    const lines = await name.evaluate(element => {
      const item = element.closest('li')!
      const walker = document.createTreeWalker(
        item,
        NodeFilter.SHOW_TEXT,
      )
      const range = document.createRange()

      while (walker.nextNode()) {
        const at = walker.currentNode.textContent!.indexOf(':')

        if (at >= 0) {
          range.setStart(
            walker.currentNode,
            at,
          )
          range.setEnd(
            walker.currentNode,
            at + 1,
          )
        }
      }

      const boxes = [...element.getClientRects()]
      const lastLine = boxes.at(-1)!
      const colon = range.getBoundingClientRect()

      return {
        count: boxes.length,
        colonOnLastLine: colon.top < lastLine.bottom && colon.bottom > lastLine.top,
      }
    })
    expect(lines.count).toBeGreaterThan(1)
    expect(lines.colonOnLastLine).toBe(true)
  },
)

test(
  'phone: a card shows its agent beside the actions button, in its row and open',
  async () => {
    const titan = await othrys.titan()
    const { card } = await titan.owner({
      args: [
        'task',
        'create',
        '--title',
        'Show both icons',
        '--key',
        'icons',
        '--folder',
        titan.folder({ name: 'icons' }),
      ],
    })
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      engine: 'chromium',
      viewport: PHONE,
      touch: true,
      reducedMotion: true,
    })

    const agentClearOfActions = async ({ shown }: { shown: Locator }) => {
      const agent = await shown.locator('.card-agent').boundingBox()
      const actions = await shown.getByRole(
        'button',
        { name: 'Card actions' },
      ).boundingBox()

      return !!agent && !!actions && agent.x + agent.width <= actions.x
    }

    const inRow = page.locator(`[data-column] [data-task="${card.id}"]`)
    await until({
      what: 'the agent beside the actions button in the row',
      check: () => agentClearOfActions({ shown: inRow }),
    })

    await inRow.locator(`[data-card="${card.id}"]`).tap()
    const open = page.locator(`[data-floating-card="${card.id}"]`)
    await until({
      what: 'the agent beside the actions button in the open card',
      check: () => agentClearOfActions({ shown: open }),
    })
  },
)

test(
  'at 320px an error, a notice and the connection status wrap inside the screen on the chat and the rows, with their dismiss buttons in full and at least 44px',
  async () => {
    const { titan } = await titanWithTasks({ project: 'narrow' })
    const refusal = `Could not stop ${LONG_WORD}`
    let online = true
    let dropConnection = () => {}
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      viewport: NARROW_PHONE,
      touch: true,
      beforeLoad: async ({ page }) => {
        await page.routeWebSocket(
          /\/ws(\?|$)/,
          async socket => {
            if (!online) {
              await socket.close()

              return
            }

            const server = socket.connectToServer()

            dropConnection = () => {
              online = false
              void socket.close()
            }

            socket.onMessage(message => {
              const sent = JSON.parse(String(message))

              if (sent.name === 'pause') {
                socket.send(JSON.stringify({
                  type: 'error',
                  scope: sent.scope,
                  id: sent.id,
                  code: 'CONFLICT',
                  error: refusal,
                }))

                return
              }

              server.send(message)
            })
          },
        )
      },
    })
    const workspace = page.locator(`[data-titan-workspace="${titan.id}"]`)
    const nav = page.getByRole(
      'button',
      { name: 'open navigation' },
    )
    const sheet = page.getByRole(
      'dialog',
      { name: 'Navigation' },
    )

    const insideScreen = async ({ target }: { target: Locator }) => {
      const shown = await box({ target })

      return shown.width > 0 && shown.left >= 0 && shown.left + shown.width <= NARROW_PHONE.width
    }

    const expectFits = async ({
      notice,
      dismiss,
    }: {
      notice: Locator
      dismiss: string
    }) => {
      const button = notice.getByRole(
        'button',
        {
          name: dismiss,
          exact: true,
        },
      )
      await until({
        what: `the notice and its ${dismiss} to be inside the screen`,
        check: async () => {
          const noticeFits = await insideScreen({ target: notice })

          return noticeFits && insideScreen({ target: button })
        },
      })
      const target = await box({ target: button })
      expect(target.width).toBeGreaterThanOrEqual(TAP_TARGET)
      expect(target.height).toBeGreaterThanOrEqual(TAP_TARGET)

      for (const shown of [
        notice,
        button,
      ]) {
        const cutOff = await shown.evaluate(element => element.scrollWidth > element.clientWidth)
        expect(cutOff).toBe(false)
      }
    }

    const banner = page.getByRole('alert').filter({ hasText: refusal })
    const status = page.getByRole('status').filter({ hasText: refusal })

    const refusedStopFits = async () => {
      await nav.tap()
      await sheet.getByRole(
        'button',
        { name: 'Stop everything' },
      ).tap()
      await page.getByRole(
        'dialog',
        { name: 'Stop everything?' },
      ).getByRole(
        'button',
        {
          name: 'Stop everything',
          exact: true,
        },
      )
        .tap()
      await expectFits({
        notice: status,
        dismiss: 'Dismiss notification',
      })
      await expectFits({
        notice: banner,
        dismiss: 'Dismiss',
      })
    }

    await refusedStopFits()

    await nav.tap()
    await sheet.getByRole(
      'button',
      { name: /^narrow/ },
    ).tap()
    await until({
      what: 'the rows to fill the screen',
      check: async () => (await box({ target: workspace.locator('.project-rows') })).left === 0,
    })
    await refusedStopFits()
    dropConnection()
    const connection = page.getByText('Connection lost. Reconnecting automatically.')
    await connection.waitFor()
    await until({
      what: 'the connection status to be inside the screen',
      check: () => insideScreen({ target: connection }),
    })
    await banner.getByRole(
      'button',
      {
        name: 'Dismiss',
        exact: true,
      },
    ).tap()
    await banner.waitFor({ state: 'detached' })
  },
)
