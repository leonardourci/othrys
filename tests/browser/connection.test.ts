import { beforeAll, expect, test } from 'vitest'
import type { Page, WebSocketRoute } from 'playwright-core'
import { startOthrys, until, type Othrys } from '../setup/othrys.ts'
import { openTitan } from './page.ts'

let othrys: Othrys
const HEARTBEAT_MS = 10_000

beforeAll(async () => {
  othrys = await startOthrys()
})

const offlineLabels = ({ page }: { page: Page }) => page.locator('.offline:visible')

const activeWorkspace = ({ page }: { page: Page }) => page.locator('[data-titan-workspace][data-active=true]')

const replyBox = ({ page }: { page: Page }) => activeWorkspace({ page }).getByRole(
  'textbox',
  {
    name: 'Reply to Titan',
    exact: true,
  },
)

test(
  'saves the server is slow to confirm are resent on the same socket without a banner or offline',
  async () => {
    const titan = await othrys.titan()
    let sockets = 0
    let pongs = 0
    let holding = true
    const held = new Map<string, (() => void)[]>()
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
                  [
                    ...held.get(sent.name) ?? [],
                    () => server.send(message),
                  ],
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

    // Past the 60 seconds a command waits, one heartbeat at a time so each gets its answer.
    for (let beat = 0; beat < 7; beat++) {
      const answered = pongs
      await page.clock.runFor(HEARTBEAT_MS)
      await until({
        what: 'the server to answer the heartbeat',
        check: () => pongs > answered,
      })
    }

    await until({
      what: 'both saves to be sent again',
      check: () => [...held.values()].every(attempts => attempts.length > 1),
    })
    expect(sockets).toBe(1)
    expect(await offlineLabels({ page }).count()).toBe(0)
    expect(await page.getByText(/Checking whether/).count()).toBe(0)

    holding = false

    for (const attempts of held.values()) {
      attempts.at(-1)!()
    }

    await until({
      what: 'the held task to be saved',
      check: () => Object.values(othrys.home().scopes[titan.id]!.state.cards ?? {})
        .some(card => card.title === 'Saved slowly'),
    })
  },
)

test(
  'a server silent for less than a minute is not offline, and a stopped one is',
  async () => {
    const titan = await othrys.titan()
    let silent = false
    const routes: WebSocketRoute[] = []
    const slow = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      beforeLoad: async ({ page }) => {
        await page.clock.install()
        await page.routeWebSocket(
          /\/ws(\?|$)/,
          async socket => {
            routes.push(socket)

            // A handler that has not returned leaves the page's socket connecting, as a busy server does.
            if (silent) {
              await new Promise(() => {})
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
    // The heartbeat gives up on the quiet socket at 30 seconds; the next one is still connecting at 45.
    await slow.clock.runFor(45_000)
    await until({
      what: 'the page to try a new socket',
      check: () => routes.length === 2,
    })
    expect(await offlineLabels({ page: slow }).count()).toBe(0)
    await slow.close()

    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
    })
    await replyBox({ page }).waitFor()
    await othrys.restart({
      whileStopped: () => offlineLabels({ page }).first()
        .waitFor(),
    })
    await until({
      what: 'the page to find the restarted server',
      check: async () => await offlineLabels({ page }).count() === 0,
    })
  },
)
