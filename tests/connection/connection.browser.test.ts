// Runs for: apps/web/src/chat, apps/web/src/shell
// Holds: saves held past the command timeout are resent on the same socket with no notice or offline badge, a server silent for under a minute is not offline, and a stopped server shows offline and the saving notice for a message sent meanwhile, both clearing once it returns.
import { beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { startOthrys, until, type Othrys } from '../setup/othrys.ts'
import { openTitan } from '../setup/browser/page.ts'

const HEARTBEAT_MS = 3_000
const COMMAND_TIMEOUT_MS = 60_000
const SILENT_LINE_MS = 15_000
const STANDSTILL_MS = 9_000

let othrys: Othrys

beforeAll(async () => {
  othrys = await startOthrys()
})

const connectionLines = ({ page }: { page: Page }) => page.getByText('Connection lost. Reconnecting automatically.')

const savingNotices = ({ page }: { page: Page }) => page.getByText(/Checking whether/)

const activeWorkspace = ({ page }: { page: Page }) => page.locator('[data-titan-workspace][data-active=true]')

const replyBox = ({ page }: { page: Page }) => activeWorkspace({ page }).getByRole(
  'textbox',
  {
    name: 'Reply to Titan',
    exact: true,
  },
)

const unfinishedHandshake = new Promise<void>(() => {})

test(
  'saves the server is slow to confirm are resent on the same socket without a banner or a connection line',
  async () => {
    const titan = await othrys.titan()
    let sockets = 0
    let pongs = 0
    let holding = true
    const held = new Map<string, {
      attempts: number
      release(): void
    }>()
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      beforeLoad: async ({ page }) => {
        await page.clock.install()
        await page.routeWebSocket(
          /\/ws(\?|$)/,
          socket => {
            sockets++
            const server = socket.connectToServer()
            socket.onMessage(message => {
              const sent = JSON.parse(String(message))
              const save = (sent.name === 'task' && sent.args?.[0] === 'create')
                || (sent.name === 'titan' && sent.args?.[0] === 'send')

              if (save && holding) {
                held.set(
                  sent.name,
                  {
                    attempts: (held.get(sent.name)?.attempts ?? 0) + 1,
                    release: () => server.send(message),
                  },
                )

                return
              }

              server.send(message)
            })
            server.onMessage(message => {
              if (JSON.parse(String(message)).type === 'pong') {
                pongs++
              }

              socket.send(message)
            })
          },
        )
      },
    })
    const workspace = activeWorkspace({ page })
    await workspace.getByRole(
      'button',
      {
        name: 'New task in Ideas',
        exact: true,
      },
    ).click()
    await workspace.getByRole(
      'textbox',
      {
        name: 'Task title',
        exact: true,
      },
    ).fill('Saved slowly')
    await workspace.getByRole(
      'button',
      {
        name: 'Save task',
        exact: true,
      },
    ).click()
    await replyBox({ page }).fill('Are you still there?')
    await replyBox({ page }).press('Enter')
    await until({
      what: 'both saves to be held',
      check: () => held.size === 2,
    })

    for (let waited = 0; waited <= COMMAND_TIMEOUT_MS; waited += HEARTBEAT_MS) {
      const answered = pongs
      await page.clock.fastForward(HEARTBEAT_MS)
      await until({
        what: 'the server to answer the heartbeat',
        check: () => pongs > answered,
      })
    }

    await until({
      what: 'both saves to be sent again',
      check: () => [...held.values()].every(heldSave => heldSave.attempts > 1),
    })
    expect(sockets).toBe(1)
    expect(await connectionLines({ page }).count()).toBe(0)
    expect(await savingNotices({ page }).count()).toBe(0)

    holding = false

    for (const heldSave of held.values()) {
      heldSave.release()
    }

    await until({
      what: 'the held task to be saved',
      check: () => Object.values(othrys.home().scopes[titan.id]?.state.cards ?? {})
        .some(card => card.title === 'Saved slowly'),
    })
  },
)

test(
  'a server that stands still for nine seconds and then answers keeps its connection and shows no connection line',
  async () => {
    const titan = await othrys.titan()
    const held: (() => void)[] = []
    let standing = false
    let sockets = 0
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      beforeLoad: async ({ page }) => {
        await page.clock.install()
        await page.routeWebSocket(
          /\/ws(\?|$)/,
          socket => {
            sockets++
            const server = socket.connectToServer()
            server.onMessage(message => {
              if (standing && JSON.parse(String(message)).type === 'pong') {
                held.push(() => socket.send(message))
              } else {
                socket.send(message)
              }
            })
          },
        )
      },
    })
    await replyBox({ page }).waitFor()
    standing = true

    for (let waited = 0; waited < STANDSTILL_MS; waited += HEARTBEAT_MS) {
      await page.clock.fastForward(HEARTBEAT_MS)
    }

    await until({
      what: 'the server to answer the pings it held back',
      check: () => held.length >= STANDSTILL_MS / HEARTBEAT_MS,
    })
    standing = false

    for (const release of held) {
      release()
    }

    await page.clock.fastForward(HEARTBEAT_MS)
    expect(await connectionLines({ page }).count()).toBe(0)
    expect(sockets).toBe(1)
  },
)

test(
  'a line that goes silent shows one connection line inside the window without moving the top bar, and a message sent meanwhile says Sending… and reaches Titan once when the network is back',
  async () => {
    const titan = await othrys.titan()
    await othrys.titan()
    let silent = false
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      beforeLoad: async ({ page }) => {
        await page.clock.install()
        await page.routeWebSocket(
          /\/ws(\?|$)/,
          async socket => {
            if (silent) {
              await unfinishedHandshake
            }

            const server = socket.connectToServer()
            let swallowed = false
            socket.onMessage(message => {
              swallowed ||= silent

              if (!swallowed) {
                server.send(message)
              }
            })
            server.onMessage(message => {
              swallowed ||= silent

              if (!swallowed) {
                socket.send(message)
              }
            })
          },
        )
      },
    })
    await replyBox({ page }).waitFor()
    const topBar = page.getByRole(
      'banner',
      { name: 'Othrys navigation' },
    )
    const places = async () => Promise.all((await topBar.getByRole('button').all()).map(async button => ({
      name: await button.getAttribute('aria-label') ?? await button.textContent(),
      place: await button.boundingBox(),
    })))
    const connected = await places()
    silent = true
    await replyBox({ page }).fill('Sent into a silent line')
    await replyBox({ page }).press('Enter')

    for (let waited = 0; waited < SILENT_LINE_MS; waited += HEARTBEAT_MS) {
      await page.clock.fastForward(HEARTBEAT_MS)
    }

    const line = connectionLines({ page })
    await line.waitFor()
    const sending = activeWorkspace({ page }).getByText(
      'Sending…',
      { exact: true },
    )
    await sending.waitFor()
    const {
      x,
      width,
    } = await line.boundingBox() ?? {
      x: -1,
      width: 0,
    }
    expect(x).toBeGreaterThanOrEqual(0)
    expect(x + width).toBeLessThanOrEqual(page.viewportSize()!.width)
    expect(await places()).toEqual(connected)

    silent = false
    await page.evaluate(() => dispatchEvent(new Event('online')))
    await line.waitFor({ state: 'detached' })
    const arrived = () => othrys.claude.sessions
      .filter(session => session.env.OTHRYS_TITAN === titan.id)
      .flatMap(session => session.received)
      .filter(received => received.includes('Sent into a silent line')).length
    await until({
      what: 'the message to reach Titan',
      check: () => arrived() > 0,
    })
    expect(arrived()).toBe(1)
    await sending.waitFor({ state: 'detached' })
  },
)

test(
  'the page says its name and that it is loading before its program arrives, and the name stays in place when it does',
  async () => {
    const titan = await othrys.titan()
    const program = Promise.withResolvers<void>()
    let page!: Page
    const opened = openTitan({
      port: othrys.port(),
      titanId: titan.id,
      beforeLoad: async ({ page: opening }) => {
        page = opening
        await page.route(
          /\.js$/,
          async route => {
            await program.promise
            await route.continue()
          },
        )
      },
    })
    await until({
      what: 'the page to open',
      check: () => page,
    })
    const name = page.getByRole('banner').getByText(
      'othrys',
      { exact: true },
    )
    const loading = page.getByText(
      'Loading…',
      { exact: true },
    )
    await loading.waitFor()
    const place = await name.boundingBox()
    program.resolve()
    await opened
    await replyBox({ page }).waitFor()
    expect(await loading.count()).toBe(0)
    expect(await name.boundingBox()).toEqual(place)
  },
)

test(
  'a stopped server shows the connection line and the saving notice until it returns, and a message typed meanwhile reaches Titan once',
  async () => {
    const titan = await othrys.titan()
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
    })
    await replyBox({ page }).waitFor()
    await othrys.restart({
      whileStopped: async () => {
        await connectionLines({ page }).first()
          .waitFor()
        await replyBox({ page }).fill('Sent while the server is stopped')
        await replyBox({ page }).press('Enter')
        await savingNotices({ page }).first()
          .waitFor()
      },
    })
    await until({
      what: 'the page to find the restarted server and drop the saving notice',
      check: async () => await connectionLines({ page }).count() === 0
        && await savingNotices({ page }).count() === 0,
    })

    const arrived = ({ text }: { text: string }) => othrys.claude.sessions
      .filter(session => session.env.OTHRYS_TITAN === titan.id)
      .flatMap(session => session.received)
      .filter(received => received.includes(text)).length
    await until({
      what: 'the message typed while offline to reach Titan',
      check: () => arrived({ text: 'Sent while the server is stopped' }) > 0,
    })
    await replyBox({ page }).fill('Sent after it is back')
    await replyBox({ page }).press('Enter')
    await until({
      what: 'the next message to reach Titan',
      check: () => arrived({ text: 'Sent after it is back' }) > 0,
    })
    expect(arrived({ text: 'Sent while the server is stopped' })).toBe(1)
  },
)
