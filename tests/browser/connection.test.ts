import { beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { startOthrys, until, type Othrys } from '../setup/othrys.ts'
import { openTitan } from './page.ts'

const HEARTBEAT_MS = 10_000
const COMMAND_TIMEOUT_MS = 60_000
const LESS_THAN_A_MINUTE_MS = 45_000
const CLOCK_STEP_MS = 5_000

let othrys: Othrys

beforeAll(async () => {
  othrys = await startOthrys()
})

const offlineLabels = ({ page }: { page: Page }) => page.locator('.offline:visible')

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
  'saves the server is slow to confirm are resent on the same socket without a banner or offline',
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
    expect(await offlineLabels({ page }).count()).toBe(0)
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
  'a server silent for less than a minute is not offline, a stopped one shows offline and the saving notice until it returns, and a message typed meanwhile reaches Titan once',
  async () => {
    const titan = await othrys.titan()
    let silent = false
    let sockets = 0
    const slow = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      beforeLoad: async ({ page }) => {
        await page.clock.install()
        await page.routeWebSocket(
          /\/ws(\?|$)/,
          async socket => {
            sockets++

            if (silent) {
              await unfinishedHandshake
            }

            const server = socket.connectToServer()
            server.onMessage(message => {
              if (!silent) {
                socket.send(message)
              }
            })
          },
        )
      },
    })
    await replyBox({ page: slow }).waitFor()
    silent = true

    for (let waited = 0; waited < LESS_THAN_A_MINUTE_MS; waited += CLOCK_STEP_MS) {
      await slow.clock.fastForward(CLOCK_STEP_MS)
    }

    await until({
      what: 'the page to try a new socket',
      check: () => sockets === 2,
    })
    expect(await offlineLabels({ page: slow }).count()).toBe(0)
    await slow.close()

    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
    })
    await replyBox({ page }).waitFor()
    await othrys.restart({
      whileStopped: async () => {
        await offlineLabels({ page }).first()
          .waitFor()
        await replyBox({ page }).fill('Sent while the server is stopped')
        await replyBox({ page }).press('Enter')
        await savingNotices({ page }).first()
          .waitFor()
      },
    })
    await until({
      what: 'the page to find the restarted server and drop the saving notice',
      check: async () => await offlineLabels({ page }).count() === 0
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
