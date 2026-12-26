// Runs for: apps/server/pauses, apps/web/src/pauses, apps/web/src/tasks
import { beforeAll, expect, onTestFinished, test } from 'vitest'
import { startOthrys, until, type Othrys } from '../setup/othrys.ts'
import { openTitan } from '../setup/browser/page.ts'

let app: Othrys
beforeAll(async () => {
  app = await startOthrys()
})

const PHONE_WIDTH = 390
const TAP_TARGET = 44

const LAYOUTS = [
  {
    width: 1440,
    place: 'the current Titan’s segment of the top bar',
  },
  {
    width: 900,
    place: 'the current Titan’s segment of the top bar',
  },
  {
    width: 899,
    place: 'the navigation sheet and not the top bar',
  },
  {
    width: PHONE_WIDTH,
    place: 'the navigation sheet and not the top bar',
  },
]

for (const {
  width,
  place,
} of LAYOUTS) {
  test(
    `Titan Stop everything asks first and remains available while idle and paused at width ${width}, in ${place}`,
    async () => {
      const phone = width < 900
      const titan = await app.titan()
      const page = await openTitan({
        port: app.port(),
        titanId: titan.id,
        viewport: {
          width,
          height: 900,
        },
        touch: phone,
        reducedMotion: true,
      })
      const chat = page.locator(`[data-titan-workspace="${titan.id}"] .titan-chat`)
      const controls = page.locator('header[aria-label="Othrys navigation"]')
      const sheet = page.getByRole(
        'dialog',
        { name: 'Navigation' },
      )
      const holder = phone ? sheet : controls
      const stop = holder.getByRole(
        'button',
        {
          name: 'Stop everything',
          exact: true,
        },
      )
      const resume = holder.getByRole(
        'button',
        {
          name: 'Resume',
          exact: true,
        },
      )
      const segment = controls.getByRole(
        'button',
        { name: 'open navigation' },
      )

      const reachControl = async () => {
        if (phone) {
          await segment.tap()
        }
      }

      await reachControl()
      await stop.waitFor({ state: 'visible' })

      if (phone) {
        expect(await controls.getByRole(
          'button',
          { name: 'Stop everything' },
        ).count()).toBe(0)
        expect((await stop.boundingBox())!.height).toBeGreaterThanOrEqual(TAP_TARGET)
        expect(await sheet.getByRole('button').last()
          .textContent()).toBe('Stop everything')
      }

      if (width === 1440) {
        await stop.hover()
        await page.getByRole('tooltip').filter({ hasText: 'Stop Titan, its workers and their jobs' })
          .waitFor()
      }

      await stop.click()

      if (phone) {
        await sheet.waitFor({ state: 'hidden' })
      }

      const stopping = page.getByRole(
        'dialog',
        { name: 'Stop everything?' },
      )
      await stopping.getByText(
        'Titan stops now. Queued messages stay.',
        { exact: true },
      ).waitFor()
      await stopping.getByRole(
        'button',
        {
          name: 'Cancel',
          exact: true,
        },
      ).waitFor()

      if (width === 1440) {
        await page.keyboard.press('Escape')
        await stopping.waitFor({ state: 'hidden' })
        await expect(stop.evaluate(button => button === document.activeElement)).resolves.toBe(true)
        expect(app.home().scopes[titan.id].state.pause).toBeUndefined()
        await stop.click()
        await stopping.waitFor()
        await page.keyboard.press('Enter')
      } else {
        await stopping.getByRole(
          'button',
          {
            name: 'Stop everything',
            exact: true,
          },
        ).click()
      }

      await until({
        what: 'Titan pause to be saved',
        check: () => Boolean(app.home().scopes[titan.id].state.pause),
      })

      if (phone) {
        await controls.getByRole(
          'button',
          { name: 'stopped: open navigation' },
        ).waitFor()
        expect(await controls.getByRole(
          'button',
          {
            name: 'Resume',
            exact: true,
          },
        ).count()).toBe(0)
      }

      await reachControl()
      await resume.waitFor({ state: 'visible' })
      await chat.locator('[data-placeholder="Message Titan to resume work"]').waitFor({ state: 'visible' })
      await resume.click()
      const resuming = page.getByRole(
        'dialog',
        { name: 'Resume everything?' },
      )
      await resuming.getByText(
        'Titan starts again.',
        { exact: true },
      ).waitFor()
      await titan.owner({ args: ['resume'] })
      await resuming.waitFor({ state: 'hidden' })
      await until({
        what: 'Titan pause to clear',
        check: () => !app.home().scopes[titan.id].state.pause,
      })
      await reachControl()
      await stop.waitFor({ state: 'visible' })
      expect(await page.getByRole(
        'button',
        {
          name: 'Resume',
          exact: true,
        },
      ).count()).toBe(0)

      expect(await chat.locator('.titan-head').count()).toBe(0)

      if (phone) {
        await stop.click()
        await stopping.getByRole(
          'button',
          {
            name: 'Stop everything',
            exact: true,
          },
        ).click()
        await until({
          what: 'the second Titan pause to be saved',
          check: () => Boolean(app.home().scopes[titan.id].state.pause),
        })
        await reachControl()
        await resume.click()
        await resuming.getByRole(
          'button',
          {
            name: 'Resume',
            exact: true,
          },
        ).click()
        await until({
          what: 'Titan pause to clear after resuming from the sheet',
          check: () => !app.home().scopes[titan.id].state.pause,
        })
      }
    },
  )
}

test(
  'Stop everything names the workers it stops and Resume the workers it starts again',
  async () => {
    const titan = await app.titan()
    const { worker } = await titan.startTask({ key: 'running' })
    const turn = app.claude.plan({
      titan: titan.id,
      match: ({ text }) => text.includes('Keep running'),
      partial: 'Running',
      hold: true,
    })
    onTestFinished(() => turn.release())
    await titan.owner({
      args: [
        'task',
        'send',
        'running',
        '--harness',
        'claude',
        '--text',
        'Keep running',
      ],
    })
    await until({
      what: 'the worker to take the held turn',
      check: () => worker.received.some(input => input.includes('Keep running')),
    })
    const page = await openTitan({
      port: app.port(),
      titanId: titan.id,
      reducedMotion: true,
    })
    const head = page.locator('header[aria-label="Othrys navigation"]')
    await head.getByRole(
      'button',
      {
        name: 'Stop everything',
        exact: true,
      },
    ).click()
    await page.getByRole(
      'dialog',
      { name: 'Stop everything?' },
    ).getByText(
      'Titan and 1 worker stop now, with their jobs. Queued messages stay.',
      { exact: true },
    )
      .waitFor()
    await page.keyboard.press('Enter')
    await until({
      what: 'Titan pause to be saved',
      check: () => Boolean(app.home().scopes[titan.id].state.pause),
    })
    await head.getByRole(
      'button',
      {
        name: 'Resume',
        exact: true,
      },
    ).click()
    const resuming = page.getByRole(
      'dialog',
      { name: 'Resume everything?' },
    )
    await resuming.getByText(
      'Titan and 1 stopped worker start again.',
      { exact: true },
    ).waitFor()
    await resuming.getByRole(
      'button',
      {
        name: 'Resume',
        exact: true,
      },
    ).click()
    await until({
      what: 'Titan pause to clear',
      check: () => !app.home().scopes[titan.id].state.pause,
    })
  },
)

test(
  'a paused project explains why its card waits and Resume clears the shared scope',
  async () => {
    const titan = await app.titan()
    const folder = titan.folder({ name: 'Controls' })
    await titan.owner({
      args: [
        'project',
        'add',
        folder,
      ],
    })
    const created = await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--key',
        'waiting',
        '--title',
        'Waiting card',
        '--project',
        folder,
      ],
    })
    await titan.owner({
      args: [
        'task',
        'start',
        'waiting',
        '--harness',
        'claude',
      ],
    })
    const started = await until({
      what: 'the card to start',
      check: () => app.home().scopes[titan.id].state.cards[created.card.id]?.agent,
    })
    const worker = await titan.agent({ cwd: started.cwd })
    await until({
      what: 'the launch turn to finish',
      check: () => worker.answered === 1,
    })
    let holdCard = true
    let pending: {
      confirm(): void
      refuse(): void
    } | undefined
    const page = await openTitan({
      port: app.port(),
      titanId: titan.id,
      reducedMotion: true,
      beforeLoad: async ({ page }) => {
        await page.routeWebSocket(
          /\/ws(\?|$)/,
          socket => {
            const server = socket.connectToServer()
            socket.onMessage(message => {
              const sent = JSON.parse(String(message))
              const cardPause = (sent.name === 'pause' || sent.name === 'resume')
              && sent.args?.includes('--task')

              if (holdCard && cardPause) {
                pending = {
                  confirm: () => server.send(message),
                  refuse: () => socket.send(JSON.stringify({
                    type: 'error',
                    scope: sent.scope,
                    id: sent.id,
                    code: 'CONFLICT',
                    error: 'Synthetic pause command refused',
                  })),
                }

                return
              }

              server.send(message)
            })
          },
        )
      },
    })
    const column = page.locator('[data-column="Controls"]')
    const pause = column.locator('.project-row-heading').getByRole(
      'button',
      {
        name: 'Pause',
        exact: true,
      },
    )
    expect((await pause.innerText()).trim()).toBe('')
    await pause.click()
    await until({
      what: 'project pause to be saved',
      check: () => Boolean(app.home().scopes[titan.id].state.projectPauses?.controls),
    })
    const card = page.locator(`[data-task="${created.card.id}"]`)
    await card.getByText(
      'Waiting · Controls is paused',
      { exact: true },
    ).waitFor()
    await column.locator('.project-row-heading').getByRole(
      'button',
      {
        name: 'Resume',
        exact: true,
      },
    )
      .click()
    await until({
      what: 'project pause to clear',
      check: () => !app.home().scopes[titan.id].state.projectPauses?.controls,
    })
    expect(await card.getByText(
      'Waiting · Controls is paused',
      { exact: true },
    ).count()).toBe(0)
    const sameCard = await card.elementHandle()
    await card.hover()
    await card.getByRole(
      'button',
      {
        name: 'Pause task',
        exact: true,
      },
    ).click()
    await card.getByText(
      'Waiting · this task is paused',
      { exact: true },
    ).waitFor()
    const first = await until({
      what: 'the card pause to wait at the socket',
      check: () => pending,
    })
    expect(app.home().scopes[titan.id].state.cards[created.card.id].pause).toBeUndefined()
    expect(await sameCard!.evaluate(node => node.isConnected)).toBe(true)
    holdCard = false
    first.confirm()
    await until({
      what: 'the card pause to be confirmed',
      check: () => app.home().scopes[titan.id].state.cards[created.card.id].pause,
    })
    pending = undefined
    holdCard = true
    await card.getByRole(
      'button',
      {
        name: 'Resume task',
        exact: true,
      },
    ).click()
    await card.getByRole(
      'button',
      {
        name: 'Pause task',
        exact: true,
      },
    ).waitFor()
    const second = await until({
      what: 'the card resume to wait at the socket',
      check: () => pending,
    })
    second.refuse()
    await page.getByText(
      'Synthetic pause command refused',
      { exact: true },
    ).waitFor()
    await card.getByText(
      'Waiting · this task is paused',
      { exact: true },
    ).waitFor()
    expect(app.home().scopes[titan.id].state.cards[created.card.id].pause).toBeDefined()
    expect(await sameCard!.evaluate(node => node.isConnected)).toBe(true)
    holdCard = false
    await card.hover()
    await card.getByRole(
      'button',
      {
        name: 'Resume task',
        exact: true,
      },
    ).click()
    await card.getByRole(
      'button',
      {
        name: 'Pause task',
        exact: true,
      },
    ).waitFor()
    expect(await sameCard!.evaluate(node => node.isConnected)).toBe(true)
  },
)

test(
  'a grouped column pauses the remaining projects and resumes all of them',
  async () => {
    const titan = await app.titan()
    const first = titan.folder({ name: 'MixedOne' })
    const second = titan.folder({ name: 'MixedTwo' })
    await titan.owner({
      args: [
        'project',
        'add',
        first,
      ],
    })
    await titan.owner({
      args: [
        'project',
        'add',
        second,
      ],
    })
    const grouped = await titan.owner({
      args: [
        'project',
        'group',
        'Mixed',
        first,
        second,
      ],
    })
    await titan.owner({
      args: [
        'pause',
        '--project',
        'MixedOne',
      ],
    })
    const saved = await until({
      what: 'the first project pause to reach the home socket',
      check: () => app.home().scopes[titan.id]?.state.projectPauses?.mixedone,
    })
    const page = await openTitan({
      port: app.port(),
      titanId: titan.id,
      reducedMotion: true,
    })
    const header = page.locator(`[data-column="${grouped.project.id}"] .project-row-heading`)
    const pause = header.getByRole(
      'button',
      {
        name: 'Pause',
        exact: true,
      },
    )
    await pause.hover()
    await page.getByText(
      'Already paused: MixedOne',
      { exact: true },
    ).waitFor({ state: 'visible' })
    await pause.click()
    await until({
      what: 'both projects to pause',
      check: () => Boolean(app.home().scopes[titan.id].state.projectPauses?.mixedtwo),
    })
    expect(app.home().scopes[titan.id].state.projectPauses?.mixedone).toEqual(saved)
    await header.getByRole(
      'button',
      {
        name: 'Resume',
        exact: true,
      },
    ).click()
    await until({
      what: 'both project pauses to clear',
      check: () => {
        const state = app.home().scopes[titan.id].state

        return !state.projectPauses?.mixedone && !state.projectPauses?.mixedtwo
      },
    })
    await pause.waitFor({ state: 'visible' })
  },
)
