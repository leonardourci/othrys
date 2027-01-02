// Runs for: apps/server/machines, apps/vitals/tests/recorded/answers, apps/web/src/accounts, apps/web/src/machines
// Holds: the Machines tab over a stand-in for `othrys-vitals`: one window size and one chosen time everywhere, historical readings following the pointer, the pale chart while another time loads, All time asking only for what is in view, what ran below the charts with its count, the long commands of a clicked moment and the way to the task, the heat line in a chat that opens the machine at its moment, the charts of a machine in its first minute and the time a new one opens with, the same without the program, naming in place, adding a machine that later goes away, the line about a nearly full disk, the install click, its failure and the removal, and Install on another computer with its steps, the user name and the line to paste. Words search what ran, and Enter opens the first hit.
import type { Locator, Page } from 'playwright-core'
import { TAILNET_NAME, VITALS_PORT } from '#machines/model.ts'
import { beforeAll, beforeEach, expect, onTestFinished, test, vi } from 'vitest'
import { startOthrys, until, type Othrys } from '../setup/othrys.ts'
import { makeThisTheDefaultHome } from '../setup/default-home.ts'
import { freezePageDate } from '../setup/clock.ts'
import { remoteComputer } from '../setup/remote-computer.ts'
import { editSettings } from '../setup/settings-file.ts'
import { fakeVitals, fakeVitalsProgram } from '../setup/vitals.ts'
import { holdTurn, MINUTE_MS, minutesFrom, runLongCommand, workedTask } from '../setup/worked-task.ts'
import { holdSends, openTitan } from '../setup/browser/page.ts'

let app: Othrys

beforeAll(async () => {
  makeThisTheDefaultHome()
  const originalFetch = fetch

  // eslint-disable-next-line othrys/object-params -- fetch owns this callback signature.
  const guardedFetch: typeof fetch = async (
    input,
    init,
  ) => {
    const url = new URL(input instanceof Request ? input.url : input)
    const tailnet = url.hostname.endsWith(TAILNET_NAME)
    const localVitals = url.hostname === '127.0.0.1' && url.port === String(VITALS_PORT)

    if (tailnet || localVitals) {
      throw new TypeError('fetch failed')
    }

    return originalFetch(
      input,
      init,
    )
  }

  // Case mocks restore this guard while old history reads can still finish.
  globalThis.fetch = guardedFetch
  app = await startOthrys()
})

beforeEach(() => app.restart())

type Vitals = Awaited<ReturnType<typeof fakeVitals>>

const OTHRYS_GIVES_UP_MS = 10_000

const tabsOf = ({ usage }: { usage: Locator }) => usage.getByRole('tablist').boundingBox()

async function openMachines({
  here,
  others = [],
  phone = false,
  beforeLoad,
}: {
  here?: Vitals
  others?: Vitals[]
  phone?: boolean
  beforeLoad?({ page }: { page: Page }): Promise<void>
}) {
  editSettings({
    change: ({ document }) => {
      document.global.machines = {
        here: here?.address ?? '',
        others: others.map(vitals => vitals.address),
      }
    },
  })
  await until({
    what: 'the machines in the page settings',
    check: () => app.home().settings.settings.machines.here === (here?.address ?? ''),
  })
  const titan = await app.titan()
  const page = await openTitan({
    port: app.port(),
    titanId: titan.id,
    viewport: phone ? {
      width: 390,
      height: 844,
    } : {
      width: 1280,
      height: 900,
    },
    touch: phone,
    engine: 'chromium',
    reducedMotion: true,
    beforeLoad,
  })
  await page.getByRole(
    'button',
    { name: 'Usage' },
  ).click()
  const usage = page.getByRole(
    'dialog',
    { name: 'Usage' },
  )
  const accounts = await usage.boundingBox()
  const accountTabs = await tabsOf({ usage })
  await usage.getByRole(
    'tab',
    { name: 'Machines' },
  ).click()

  return {
    page,
    usage,
    accounts,
    accountTabs,
  }
}

const openMachineRow = ({
  usage,
  at = 0,
}: {
  usage: Locator
  at?: number
}) => usage.getByRole(
  'button',
  { name: 'Open studio' },
).nth(at)

const openMachine = ({
  usage,
  at,
}: {
  usage: Locator
  at?: number
}) => openMachineRow({
  usage,
  at,
}).click()

const chooseTime = ({
  usage,
  name,
}: {
  usage: Locator
  name: string
}) => usage.getByRole(
  'radio',
  {
    name,
    exact: true,
  },
).click()

const chosenTime = ({ usage }: { usage: Locator }) => usage.locator('[role=radio][aria-checked=true]').innerText()

const plotOf = async ({ usage }: { usage: Locator }) => (await usage.locator('[data-plot]').first()
  .boundingBox())!

const historiesAsked = ({ vitals }: { vitals: Vitals }) => vitals.asked.filter(url => url.startsWith('GET /v1/history')).length

for (const phone of [
  false,
  true,
]) {
  test(
    `the usage window keeps its size and the chosen time from the list into a machine${phone ? ' on a phone' : ''}`,
    async () => {
      const here = await fakeVitals({ history: 'filled' })
      const {
        usage,
        accounts,
        accountTabs,
      } = await openMachines({
        here,
        phone,
      })
      await usage.getByRole(
        'button',
        { name: 'Open studio' },
      ).waitFor()
      const list = await usage.boundingBox()
      expect(await tabsOf({ usage })).toEqual(accountTabs)
      await chooseTime({
        usage,
        name: '6 hours',
      })
      await openMachine({ usage })
      await usage.getByRole(
        'img',
        { name: 'Heat' },
      ).waitFor()

      expect(await chosenTime({ usage })).toBe('6 hours')
      expect(list).toEqual(accounts)
      expect(await usage.boundingBox()).toEqual(accounts)
      expect(await tabsOf({ usage })).toEqual(accountTabs)
      const overflow = await usage.locator('.usage-body').evaluate(body => body.scrollWidth - body.clientWidth)
      expect(overflow).toBeLessThanOrEqual(0)

      await usage.getByRole(
        'button',
        { name: 'All machines' },
      ).click()
      expect(await chosenTime({ usage })).toBe('6 hours')
    },
  )
}

const rowOf = ({
  usage,
  title,
}: {
  usage: Locator
  title: string
}) => usage.locator('.ran-row').filter({ hasText: title })

test(
  'the timeline shows readings and running tasks at the pointer, and a row opens its task in its Titan',
  async () => {
    const here = await fakeVitals({ history: 'filled' })
    const other = await app.titan()
    await other.startTask({ key: 'elsewhere' })
    const { id } = await other.task({ key: 'elsewhere' })
    here.keepRuns({
      runs: [
        {
          name: 'Othrys task',
          ref: id as string,
          start: '2026-01-05T10:20:00Z',
          end: '2026-01-05T10:40:00Z',
        },
        {
          name: 'Android build',
          start: '2026-01-05T10:48:00Z',
        },
      ],
    })
    const {
      page,
      usage,
    } = await openMachines({ here })
    await page.clock.setSystemTime('2026-01-05T11:00:00Z')
    await openMachine({ usage })
    const task = rowOf({
      usage,
      title: 'Task elsewhere',
    })
    const build = rowOf({
      usage,
      title: 'Android build',
    })
    await task.waitFor()
    const moment = usage.locator('.machine-moment-time')
    const weightOf = ({ row }: { row: Locator }) => row.getByText(/Task|Android/)
      .evaluate(element => Number(getComputedStyle(element).fontWeight))
    expect(await moment.innerText()).toBe('Now · 1 running')
    expect(await weightOf({ row: build })).toBeGreaterThan(await weightOf({ row: task }))

    const strip = await plotOf({ usage })
    await build.scrollIntoViewIfNeeded()
    const buildBars = await build.locator('[data-plot]').boundingBox()
    await page.mouse.move(
      strip.x + strip.width / 2,
      buildBars!.y + 5,
    )
    await until({
      what: 'the count half an hour ago',
      check: async () => /^\d.* · 1 task running$/.test(await moment.innerText()),
    })
    expect(await weightOf({ row: task })).toBeGreaterThan(await weightOf({ row: build }))
    expect(await build.getByRole('button').count()).toBe(0)

    const timeline = usage.getByRole(
      'group',
      {
        name: 'Timeline',
        exact: true,
      },
    )
    await timeline.getByRole(
      'img',
      {
        name: 'Heat',
        exact: true,
      },
    ).scrollIntoViewIfNeeded()
    const chart = await plotOf({ usage })
    await page.mouse.move(
      chart.x + chart.width * 0.51,
      chart.y + 20,
    )
    await timeline.getByText(
      '48 °C',
      { exact: true },
    ).waitFor()
    expect(await timeline.getByText(
      '8 of 15',
      { exact: true },
    ).isVisible()).toBe(true)
    expect(await timeline.getByText(
      '8 of 48 GB',
      { exact: true },
    ).isVisible()).toBe(true)
    await page.mouse.move(
      chart.x + chart.width * 0.81,
      chart.y + 20,
    )
    await timeline.getByText(
      '54 °C',
      { exact: true },
    ).waitFor()
    expect(await timeline.getByText(
      '14 of 15',
      { exact: true },
    ).isVisible()).toBe(true)
    expect(await timeline.getByText(
      '14 of 48 GB',
      { exact: true },
    ).isVisible()).toBe(true)

    await chooseTime({
      usage,
      name: 'All time',
    })
    await usage.locator('.machine-charts:not(.opacity-40)').waitFor()
    await task.locator('[data-plot]').click()
    await usage.getByRole(
      'button',
      { name: 'Open task' },
    ).click()
    await page.locator(`[data-titan-workspace="${other.id}"] .card.selected`).getByText('Task elsewhere')
      .first()
      .waitFor()
    expect(await usage.count()).toBe(0)
  },
)

test(
  'what ran is searched by its words above the list, without moving the page, and Enter opens the first hit',
  async () => {
    const here = await fakeVitals({ history: 'filled' })
    const titan = await app.titan()
    await titan.startTask({ key: 'searched' })
    const { id } = await titan.task({ key: 'searched' })
    here.keepRuns({
      runs: [
        {
          name: 'Othrys task',
          ref: id as string,
          start: '2026-01-05T10:20:00Z',
          end: '2026-01-05T10:40:00Z',
        },
        {
          name: 'Android build',
          start: '2026-01-05T10:48:00Z',
        },
      ],
    })
    const {
      page,
      usage,
    } = await openMachines({ here })
    await page.clock.setSystemTime('2026-01-05T11:00:00Z')
    await openMachine({ usage })
    const field = usage.getByRole(
      'combobox',
      { name: 'Search what ran here' },
    )
    const rows = usage.locator('.ran-row')
    await field.waitFor()
    await expect.poll(() => rows.count()).toBe(2)
    expect(await field.evaluate(element => element === document.activeElement)).toBe(false)

    await field.click()
    const place = await field.boundingBox()
    await field.fill('searched task')
    await expect.poll(() => rows.allInnerTexts()).toEqual(['Task searched'])
    expect(await field.boundingBox()).toEqual(place)
    await field.press('Enter')
    await usage.getByRole(
      'button',
      { name: 'Open task' },
    ).waitFor()
    await field.press('Escape')
    await expect.poll(() => rows.count()).toBe(2)
  },
)

test(
  'the longest rows come first, a search finds one not loaded yet, and scrolling brings the others',
  async () => {
    const here = await fakeVitals({ history: 'filled' })
    const builds = 70
    here.keepRuns({
      runs: Array.from(
        { length: builds },
        (
          _,
          index,
        ) => ({
          name: `Build ${index}`,
          start: minutesFrom({
            time: '2026-01-05T10:05:00Z',
            minutes: index / 2,
          }),
          end: '2026-01-05T10:50:00Z',
        }),
      ),
    })
    const {
      page,
      usage,
    } = await openMachines({ here })
    await page.clock.setSystemTime('2026-01-05T11:00:00Z')
    await openMachine({ usage })
    const rows = usage.locator('.ran-row')
    await expect.poll(() => rows.first().textContent()).toBe('Build 0')
    expect(await rows.count()).toBeLessThan(builds)
    const field = usage.getByRole(
      'combobox',
      { name: 'Search what ran here' },
    )
    const letGo = await holdSends({ page })
    await field.fill(`build ${builds - 1}`)
    await usage.locator('[data-pending]').waitFor()
    expect(await rows.count()).toBeGreaterThan(1)
    await letGo()
    await expect.poll(() => rows.allTextContents()).toEqual([`Build ${builds - 1}`])
    await field.press('Escape')
    await until({
      what: 'the short list again after the search',
      check: async () => {
        const shown = await rows.count()

        return shown > 1 && shown < builds
      },
    })

    await until({
      what: 'every row after scrolling to the end',
      check: async () => {
        await rows.last().scrollIntoViewIfNeeded()

        return await rows.count() === builds
      },
    })
    expect(await rows.last().textContent()).toBe(`Build ${builds - 1}`)
  },
)

test(
  'a row shows the long commands of the moment it was clicked at, also of a task in another Titan',
  async () => {
    const here = await fakeVitals({ history: 'filled' })
    const titan = await app.titan()
    const {
      id,
      worker,
    } = await workedTask({
      titan,
      key: 'built',
    })
    const command = await runLongCommand({
      app,
      titan,
      key: 'built',
      worker,
      command: 'pnpm run build-everything',
    })
    here.keepRuns({
      runs: [
        {
          name: 'Othrys task',
          ref: id,
          start: minutesFrom({
            time: command.from,
            minutes: -20,
          }),
          end: minutesFrom({
            time: command.to,
            minutes: 1,
          }),
        },
      ],
    })
    const {
      page,
      usage,
    } = await openMachines({ here })
    const now = minutesFrom({
      time: command.to,
      minutes: 3,
    })
    await page.clock.setSystemTime(now)
    await openMachine({ usage })
    const row = rowOf({
      usage,
      title: 'Task built',
    })
    await row.waitFor()
    await row.scrollIntoViewIfNeeded()
    const strip = (await row.locator('[data-plot]').boundingBox())!
    const lastMinute = Math.floor(Date.parse(now) / MINUTE_MS) * MINUTE_MS
    const clickAt = ({ time }: { time: string }) => page.mouse.click(
      strip.x + strip.width * (1 - (lastMinute - Date.parse(time)) / (60 * MINUTE_MS)),
      strip.y + 5,
    )
    const commands = usage.getByRole(
      'list',
      { name: 'Commands of 10 seconds or more' },
    )

    await clickAt({
      time: minutesFrom({
        time: command.from,
        minutes: 0.25,
      }),
    })
    await commands.getByText('pnpm run build-everything').waitFor()
    expect(await commands.innerText()).toContain('30 s')

    await clickAt({
      time: minutesFrom({
        time: command.from,
        minutes: -10,
      }),
    })
    await usage.getByText('No command of 10 seconds or more ran then.').waitFor()
    expect(await commands.count()).toBe(0)

    await row.getByText('Task built').click()
    expect(await usage.getByRole(
      'button',
      { name: 'Open task' },
    ).count()).toBe(0)
  },
)

test(
  'the heat line in a chat opens the machine at that moment, and the usage icon says it until the heat is over',
  async () => {
    const here = await fakeVitals({ history: 'filled' })
    const titan = await app.titan()
    const { worked } = await workedTask({
      titan,
      key: 'heating',
    })
    editSettings({
      change: ({ document }) => {
        document.global.machines = {
          here: here.address,
          others: [],
        }
      },
    })
    const turn = await holdTurn({
      app,
      titan,
      key: 'heating',
    })
    const page = await openTitan({
      port: app.port(),
      titanId: titan.id,
      viewport: {
        width: 1280,
        height: 900,
      },
      engine: 'chromium',
      reducedMotion: true,
    })
    here.setHeat({
      state: 'hot',
      celsius: 91.4,
      hotSince: worked,
    })
    await titan.owner({ args: ['machines'] })
    await page.getByRole(
      'button',
      { name: 'Usage, a machine is slowing down because of heat' },
    ).waitFor()
    await page.clock.setSystemTime(minutesFrom({
      time: worked,
      minutes: 90,
    }))
    await page.getByRole(
      'button',
      { name: 'studio is slowing down because of heat · 91 °C' },
    ).click()

    const usage = page.getByRole(
      'dialog',
      { name: 'Usage' },
    )
    await usage.getByRole(
      'button',
      { name: 'Rename studio' },
    ).waitFor()
    await usage.locator('.machine-charts').waitFor()
    expect(await chosenTime({ usage })).toBe('6 hours')
    expect(await usage.locator('.machine-moment-time').innerText()).toMatch(/^\d/)

    turn.release()
    here.setHeat({
      state: 'normal',
      celsius: 60,
    })
    await titan.owner({ args: ['machines'] })
    await page.locator('nav [data-ui-action=quota]').waitFor()
  },
)

test(
  'a nearly full disk is said below its machine with the free space, after the heat, and not while there is room or nobody says it',
  async () => {
    const here = await fakeVitals({ disk: 'nearly full' })
    const roomy = await fakeVitals()
    const older = await fakeVitals({ disk: 'not said' })
    const {
      page,
      usage,
    } = await openMachines({
      here,
      others: [
        roomy,
        older,
      ],
    })
    const since = '2026-12-24T19:40:00Z'
    const {
      day,
      clock,
    } = await page.evaluate(
      ({ at }) => ({
        day: new Date(at).toLocaleDateString(
          [],
          {
            month: 'short',
            day: 'numeric',
          },
        ),
        clock: new Date(at).toLocaleTimeString(
          [],
          {
            hour: 'numeric',
            minute: '2-digit',
          },
        ),
      }),
      { at: since },
    )
    const line = usage.getByText('Disk nearly full')
    const saysSince = ({ text }: { text: string }) => until({
      what: `the disk line with ${text}`,
      check: async () => await line.innerText() === `Disk nearly full since ${text} · 100 GB free`,
    })
    await page.clock.setSystemTime(minutesFrom({
      time: since,
      minutes: 3 * 24 * 60,
    }))
    await saysSince({ text: `${day}, ${clock}` })
    await until({
      what: 'all three machines with their disk',
      check: async () => await usage.getByRole(
        'progressbar',
        { name: 'Disk used' },
      ).count() === 3,
    })
    expect(await line.count()).toBe(1)

    await page.clock.setSystemTime(minutesFrom({
      time: since,
      minutes: 5,
    }))
    here.setHeat({
      state: 'hot',
      celsius: 98.3,
      hotSince: since,
    })
    await openMachine({ usage })
    const heat = usage.getByText('Slowing down because of heat since')
    await heat.waitFor()
    await saysSince({ text: clock })
    expect((await heat.boundingBox())!.y).toBeLessThan((await line.boundingBox())!.y)
  },
)

test(
  'without othrys-vitals the tab still shows what ran on this machine',
  async () => {
    const here = await fakeVitals()
    here.sleep()
    const { worked } = await workedTask({
      titan: await app.titan(),
      key: 'unwatched',
    })
    const {
      page,
      usage,
    } = await openMachines({ here })
    // The rows end at the last full minute, and this task only just worked.
    await page.clock.setSystemTime(minutesFrom({
      time: worked,
      minutes: 2,
    }))
    await usage.getByRole(
      'tab',
      { name: 'Accounts' },
    ).click()
    await usage.getByRole(
      'tab',
      { name: 'Machines' },
    ).click()

    await usage.getByRole(
      'list',
      { name: 'What ran here' },
    ).getByRole(
      'button',
      { name: 'Task unwatched' },
    )
      .waitFor()
  },
)

test(
  'the last chart stays, pale, until the readings of a time never read before are there',
  async () => {
    const here = await fakeVitals({ history: 'filled' })
    const release = here.holdHistory({ longerThanMs: 60 * MINUTE_MS })
    const {
      page,
      usage,
    } = await openMachines({
      here,
      beforeLoad: ({ page }) => freezePageDate({
        page,
        at: '2026-01-05T11:00:00Z',
      }),
    })
    await openMachine({ usage })
    await chooseTime({
      usage,
      name: 'Hour',
    })
    const timeline = usage.getByRole(
      'group',
      {
        name: 'Timeline',
        exact: true,
      },
    )
    const heatChart = timeline.getByRole(
      'img',
      {
        name: 'Heat',
        exact: true,
      },
    )
    const opacity = () => timeline.evaluate(element => Number(getComputedStyle(element).opacity))
    const share = 0.512
    await heatChart.waitFor()
    await until({
      what: 'the chart of the hour',
      check: async () => await opacity() === 1,
    })
    await heatChart.scrollIntoViewIfNeeded()
    const hourPlot = await plotOf({ usage })
    await page.mouse.move(
      hourPlot.x + hourPlot.width * share,
      hourPlot.y + 20,
    )
    await timeline.getByText(
      '48 °C',
      { exact: true },
    ).waitFor()
    expect(await timeline.getByText(
      '8 of 15',
      { exact: true },
    ).isVisible()).toBe(true)
    expect(await timeline.getByText(
      '8 of 48 GB',
      { exact: true },
    ).isVisible()).toBe(true)

    await chooseTime({
      usage,
      name: 'Day',
    })
    await until({
      what: 'the pale chart',
      check: async () => await opacity() < 1,
    })
    await heatChart.waitFor()
    await heatChart.scrollIntoViewIfNeeded()
    const palePlot = await plotOf({ usage })
    await page.mouse.move(
      palePlot.x + palePlot.width * share,
      palePlot.y + 20,
    )
    await timeline.getByText(
      '48 °C',
      { exact: true },
    ).waitFor()
    expect(await timeline.getByText(
      '8 of 15',
      { exact: true },
    ).isVisible()).toBe(true)
    expect(await timeline.getByText(
      '8 of 48 GB',
      { exact: true },
    ).isVisible()).toBe(true)
    expect(await opacity()).toBeLessThan(1)

    release()
    await until({
      what: 'the chart of the day',
      check: async () => await opacity() === 1,
    })
    await page.mouse.move(
      1,
      1,
    )
    await heatChart.waitFor()
    await heatChart.scrollIntoViewIfNeeded()
    const dayPlot = await plotOf({ usage })
    await page.mouse.move(
      dayPlot.x + dayPlot.width * share,
      dayPlot.y + 20,
    )
    await timeline.getByText(
      '51 °C',
      { exact: true },
    ).waitFor()
    expect(await timeline.getByText(
      '11 of 15',
      { exact: true },
    ).isVisible()).toBe(true)
    expect(await timeline.getByText(
      '11 of 48 GB',
      { exact: true },
    ).isVisible()).toBe(true)
    expect(await opacity()).toBe(1)
  },
)

test(
  'the list, a machine and each time that was read before open at once, also on a new page while no machine answers',
  async () => {
    const here = await fakeVitals({ history: 'filled' })
    here.keepRuns({
      runs: [
        {
          name: 'Android build',
          start: '2020-01-01T00:00:00Z',
        },
      ],
    })
    const {
      page,
      usage,
    } = await openMachines({
      here,
      beforeLoad: ({ page }) => freezePageDate({
        page,
        at: '2026-01-05T11:00:00Z',
      }),
    })
    const listCharts = usage.locator('.machine-row svg path')
    const timeline = usage.getByRole(
      'group',
      {
        name: 'Timeline',
        exact: true,
      },
    )
    const heatChart = timeline.getByRole(
      'img',
      {
        name: 'Heat',
        exact: true,
      },
    )
    const share = 0.512
    const times = [
      {
        name: 'Day',
        heat: '51 °C',
        cores: '11 of 15',
        memory: '11 of 48 GB',
      },
      {
        name: '30 days',
        heat: '45 °C',
        cores: '5 of 15',
        memory: '5 of 48 GB',
      },
      {
        name: 'Hour',
        heat: '48 °C',
        cores: '8 of 15',
        memory: '8 of 48 GB',
      },
    ]
    await listCharts.first().waitFor()
    await openMachine({ usage })

    for (const {
      name,
      heat,
      cores,
      memory,
    } of times) {
      await chooseTime({
        usage,
        name,
      })
      await heatChart.waitFor()
      await until({
        what: `the chart of ${name}`,
        check: () => timeline.evaluate(element => getComputedStyle(element).opacity === '1'),
      })
      await heatChart.scrollIntoViewIfNeeded()
      const chart = await plotOf({ usage })
      await page.mouse.move(
        chart.x + chart.width * share,
        chart.y + 20,
      )
      await timeline.getByText(
        heat,
        { exact: true },
      ).waitFor()
      expect(await timeline.getByText(
        cores,
        { exact: true },
      ).isVisible()).toBe(true)
      expect(await timeline.getByText(
        memory,
        { exact: true },
      ).isVisible()).toBe(true)
    }

    await chooseTime({
      usage,
      name: 'Day',
    })
    await usage.getByRole(
      'button',
      {
        name: 'All machines',
        exact: true,
      },
    ).click()
    await listCharts.first().waitFor()
    await openMachine({ usage })
    await heatChart.waitFor()
    await until({
      what: 'the chart of the day before holding sends',
      check: () => timeline.evaluate(element => getComputedStyle(element).opacity === '1'),
    })
    await heatChart.scrollIntoViewIfNeeded()
    const dayPlot = await plotOf({ usage })
    await page.mouse.move(
      dayPlot.x + dayPlot.width * share,
      dayPlot.y + 20,
    )
    await timeline.getByText(
      '51 °C',
      { exact: true },
    ).waitFor()
    expect(await timeline.getByText(
      '11 of 15',
      { exact: true },
    ).isVisible()).toBe(true)
    expect(await timeline.getByText(
      '11 of 48 GB',
      { exact: true },
    ).isVisible()).toBe(true)
    const sendHeld = await holdSends({ page })
    await page.keyboard.press('Escape')
    await usage.waitFor({ state: 'detached' })
    await page.getByRole(
      'button',
      { name: 'Usage' },
    ).click()
    await usage.getByRole(
      'tab',
      { name: 'Machines' },
    ).click()
    await openMachine({ usage })
    await chooseTime({
      usage,
      name: 'Day',
    })
    await heatChart.waitFor()
    await until({
      what: 'the retained chart of the day while sends are held',
      check: () => timeline.evaluate(element => getComputedStyle(element).opacity === '1'),
    })
    await heatChart.scrollIntoViewIfNeeded()
    const reopenedPlot = await plotOf({ usage })
    await page.mouse.move(
      reopenedPlot.x + reopenedPlot.width * share,
      reopenedPlot.y + 20,
    )
    await timeline.getByText(
      '51 °C',
      { exact: true },
    ).waitFor()
    expect(await timeline.getByText(
      '11 of 15',
      { exact: true },
    ).isVisible()).toBe(true)
    expect(await timeline.getByText(
      '11 of 48 GB',
      { exact: true },
    ).isVisible()).toBe(true)
    await sendHeld()
    here.holdHistory()
    const soon = { timeout: OTHRYS_GIVES_UP_MS / 2 }
    const soonCondition = { timeoutMs: soon.timeout }
    await page.reload()
    await page.getByRole(
      'button',
      { name: 'Usage' },
    ).click()
    await usage.getByRole(
      'tab',
      { name: 'Machines' },
    ).click()
    await listCharts.first().waitFor(soon)
    await openMachine({ usage })

    for (const {
      name,
      heat,
      cores,
      memory,
    } of times) {
      await chooseTime({
        usage,
        name,
      })
      await heatChart.waitFor(soon)
      await until({
        what: `the retained chart of ${name} after reloading`,
        check: () => timeline.evaluate(element => getComputedStyle(element).opacity === '1'),
        ...soonCondition,
      })
      await heatChart.scrollIntoViewIfNeeded()
      const chart = await plotOf({ usage })
      await page.mouse.move(
        chart.x + chart.width * share,
        chart.y + 20,
      )
      await timeline.getByText(
        heat,
        { exact: true },
      ).waitFor(soon)
      expect(await timeline.getByText(
        cores,
        { exact: true },
      ).isVisible()).toBe(true)
      expect(await timeline.getByText(
        memory,
        { exact: true },
      ).isVisible()).toBe(true)
      await usage.getByText('Android build').waitFor(soon)
      expect(await usage.getByText('Reading its history…').count()).toBe(0)
    }
  },
)

test(
  'a machine watched for twenty minutes says since what time, and since what day in a longer span',
  async () => {
    const here = await fakeVitals({
      history: 'filled',
      watchedMs: 20 * 60_000,
    })
    const { usage } = await openMachines({ here })
    await openMachine({ usage })
    const text = usage.getByText(/^No readings before/).first()
    await text.waitFor()
    expect(await text.innerText()).toMatch(/before \d{1,2}:\d{2}/)

    await chooseTime({
      usage,
      name: '30 days',
    })
    await until({
      what: 'the day of the first reading',
      check: async () => /before [A-Z][a-z]{2} \d/.test(await text.innerText()),
    })
  },
)

const reachesBack = ({
  vitals,
  days,
}: {
  vitals: Vitals
  days: number
}) => {
  const spans = vitals.asked.filter(asked => asked.startsWith('GET /v1/history')).map(asked => {
    const { searchParams } = new URL(
      asked.slice('GET '.length),
      vitals.address,
    )

    return {
      from: Date.parse(searchParams.get('from')!),
      to: Date.parse(searchParams.get('to')!),
    }
  })
  const newest = Math.max(...spans.map(span => span.to))

  return spans.some(span => newest - span.from >= days * 24 * 60 * MINUTE_MS)
}

test(
  'a machine watched for less than a minute shows the ground of its charts, and the line comes with the first minute',
  async () => {
    const here = await fakeVitals({
      history: 'filled',
      watchedMs: 0,
    })
    const {
      page,
      usage,
    } = await openMachines({ here })
    await openMachineRow({ usage }).waitFor()
    await until({
      what: 'the answer without a finished minute',
      check: () => historiesAsked({ vitals: here }) > 0,
    })
    const ground = usage.locator('.machine-row .machine-ground')
    expect(await ground.count()).toBe(3)
    expect((await ground.first().boundingBox())!.width).toBeGreaterThan(100)
    expect(await usage.locator('.machine-row .machine-line').count()).toBe(0)

    const lastAsked = new URL(
      here.asked.findLast(asked => asked.startsWith('GET /v1/history'))!.slice('GET '.length),
      here.address,
    )
    await page.clock.setSystemTime(minutesFrom({
      time: lastAsked.searchParams.get('to')!,
      minutes: 3,
    }))
    await usage.getByRole(
      'tab',
      { name: 'Accounts' },
    ).click()
    await usage.getByRole(
      'tab',
      { name: 'Machines' },
    ).click()
    await usage.locator('.machine-row .machine-line').first()
      .waitFor({ state: 'attached' })
  },
)

test(
  'a machine just added opens with the time its history fills, until a click on another one',
  async () => {
    const here = await fakeVitals({ history: 'filled' })
    const added = await fakeVitals({
      history: 'filled',
      watchedMs: 4 * MINUTE_MS,
    })
    const {
      page,
      usage,
    } = await openMachines({ here })
    await openMachineRow({ usage }).waitFor()
    await chooseTime({
      usage,
      name: 'Day',
    })
    await usage.getByRole(
      'button',
      { name: 'Add a machine' },
    ).click()
    await usage.getByLabel('Address of a machine').fill(added.address)
    await page.keyboard.press('Enter')
    await until({
      what: 'the history of the added machine',
      check: () => historiesAsked({ vitals: added }) > 0,
    })
    expect(await chosenTime({ usage })).toBe('Day')

    await openMachine({
      usage,
      at: 1,
    })
    await usage.locator('.machine-charts').waitFor()
    expect(await chosenTime({ usage })).toBe('Hour')

    await chooseTime({
      usage,
      name: 'Day',
    })
    expect(await chosenTime({ usage })).toBe('Day')
    await usage.getByRole(
      'button',
      { name: 'All machines' },
    ).click()
    await openMachine({ usage })
    expect(await chosenTime({ usage })).toBe('Day')
  },
)

test(
  'All time asks for older days only when they come into view',
  async () => {
    const here = await fakeVitals({ history: 'filled' })
    const {
      page,
      usage,
    } = await openMachines({ here })
    await openMachine({ usage })
    await usage.locator('.machine-charts').waitFor()
    await chooseTime({
      usage,
      name: 'All time',
    })
    const later = usage.getByRole(
      'button',
      { name: '30 days later' },
    )
    await later.waitFor()
    await until({
      what: 'the newest 30 days',
      check: () => reachesBack({
        vitals: here,
        days: 30,
      }),
    })
    await usage.locator('.machine-charts:not(.opacity-40)').waitFor()
    expect(await later.isDisabled()).toBe(true)
    expect(reachesBack({
      vitals: here,
      days: 60,
    })).toBe(false)

    const plot = await plotOf({ usage })
    await page.mouse.move(
      plot.x + 50,
      plot.y + 20,
    )
    await page.mouse.down()
    await page.mouse.move(
      plot.x + 250,
      plot.y + 20,
      { steps: 5 },
    )
    await page.mouse.up()
    await until({
      what: 'the 30 days before',
      check: () => reachesBack({
        vitals: here,
        days: 60,
      }),
    })
    expect(await later.isDisabled()).toBe(false)
  },
)

test(
  'a drag counts every step and stays where it ended, also when the page is too busy to draw in between',
  async () => {
    const here = await fakeVitals({ history: 'filled' })
    const {
      page,
      usage,
    } = await openMachines({ here })
    await openMachine({ usage })
    await usage.locator('.machine-charts').waitFor()
    await chooseTime({
      usage,
      name: 'All time',
    })
    await until({
      what: 'the newest 30 days',
      check: () => reachesBack({
        vitals: here,
        days: 30,
      }),
    })
    await usage.locator('.machine-charts:not(.opacity-40)').waitFor()

    await page.evaluate(() => {
      const plot = document.querySelector('.machine-charts [data-plot] svg')!
      const {
        left,
        width,
      } = plot.getBoundingClientRect()
      const frames: FrameRequestCallback[] = []
      const { requestAnimationFrame } = window
      const { setPointerCapture } = Element.prototype
      window.requestAnimationFrame = frames.push.bind(frames)
      Element.prototype.setPointerCapture = () => {}

      const point = ({
        type,
        share,
      }: {
        type: string
        share: number
      }) => {
        plot.dispatchEvent(new PointerEvent(
          type,
          {
            bubbles: true,
            clientX: left + width * share,
          },
        ))
        frames.splice(0).forEach(frame => frame(0))
      }

      point({
        type: 'pointerdown',
        share: 0,
      })
      point({
        type: 'pointermove',
        share: 0.6,
      })
      point({
        type: 'pointermove',
        share: 1.2,
      })
      point({
        type: 'pointerup',
        share: 1.2,
      })
      point({
        type: 'pointermove',
        share: 0.5,
      })
      window.requestAnimationFrame = requestAnimationFrame
      Element.prototype.setPointerCapture = setPointerCapture
    })
    await until({
      what: 'the days that only both steps together reach',
      check: () => reachesBack({
        vitals: here,
        days: 90,
      }),
    })
  },
)

const nameField = ({ usage }: { usage: Locator }) => usage.getByLabel('Machine name')

const rename = async ({
  usage,
  from,
  to,
  key,
  page,
}: {
  usage: Locator
  from: string
  to: string
  key: string
  page: Page
}) => {
  await usage.getByRole(
    'button',
    { name: `Rename ${from}` },
  ).click()
  await nameField({ usage }).fill(to)
  await page.keyboard.press(key)
}

test(
  'a machine is named where its name stands: Enter keeps it, Escape does not, and a refusal says why',
  async () => {
    const here = await fakeVitals({ history: 'filled' })
    const {
      page,
      usage,
    } = await openMachines({ here })
    await openMachine({ usage })
    await rename({
      usage,
      page,
      from: 'studio',
      to: 'Mac',
      key: 'Enter',
    })
    await usage.getByRole(
      'button',
      { name: 'Rename Mac' },
    ).waitFor()

    await rename({
      usage,
      page,
      from: 'Mac',
      to: 'Other',
      key: 'Escape',
    })
    await usage.getByRole(
      'button',
      { name: 'Rename Mac' },
    ).waitFor()

    await rename({
      usage,
      page,
      from: 'Mac',
      to: 'x'.repeat(61),
      key: 'Enter',
    })
    await usage.getByText('A name has at most 60 characters.').waitFor()
    expect(here.asked.filter(url => url.startsWith('PUT'))).toHaveLength(2)
  },
)

test(
  'a machine added by its address joins the list, and one that goes away keeps its last readings',
  async () => {
    const here = await fakeVitals({ history: 'filled' })
    const laptop = await fakeVitals({ history: 'filled' })
    const {
      page,
      usage,
    } = await openMachines({ here })
    await usage.getByRole(
      'button',
      { name: 'Add a machine' },
    ).click()
    const address = usage.getByLabel('Address of a machine')
    await address.fill('127.0.0.1:9')
    await page.keyboard.press('Enter')
    await usage.getByRole('alert').getByText('does not answer')
      .waitFor()

    await address.fill(laptop.address)
    await page.keyboard.press('Enter')
    const rows = usage.getByRole(
      'button',
      { name: 'Open studio' },
    )
    await rows.nth(1).getByText('of 15 cores')
      .waitFor()

    laptop.sleep()
    await rows.nth(1).getByText('does not answer')
      .waitFor()
    expect(await rows.nth(1).innerText()).toContain('of 15 cores')
    expect(await rows.nth(0).innerText()).not.toContain('does not answer')
  },
)

test(
  'one click installs othrys-vitals and shows this machine, a failure stays in the window, and Remove asks first',
  async () => {
    const program = fakeVitalsProgram()
    const vitals = await fakeVitals({ history: 'filled' })
    const realFetch = fetch

    // eslint-disable-next-line othrys/object-params -- fetch owns this callback signature.
    const reroutedFetch: typeof fetch = (
      input,
      init,
    ) => realFetch(
      String(input).replace(
        'http://127.0.0.1:4748',
        program.installed() ? vitals.address : 'http://127.0.0.1:9',
      ),
      init,
    )

    vi.stubGlobal(
      'fetch',
      reroutedFetch,
    )
    onTestFinished(() => void vi.unstubAllGlobals())
    const {
      page,
      usage,
    } = await openMachines({})
    const install = usage.getByRole(
      'button',
      { name: 'Install' },
    )
    program.refuse({ why: 'Port 4748 already has an answer.' })
    await install.click()
    await usage.getByRole('alert').getByText('Port 4748 already has an answer.')
      .waitFor()
    expect(await page.getByText('Port 4748 already has an answer.').count()).toBe(1)

    program.accept()
    await install.click()
    await openMachine({ usage })
    await usage.getByText('othrys-vitals 0.1.0').waitFor()
    expect(await usage.getByRole('alert').count()).toBe(0)

    const remove = usage.getByRole(
      'button',
      {
        name: 'Remove',
        exact: true,
      },
    )
    const question = page.getByRole(
      'dialog',
      { name: 'Remove othrys-vitals?' },
    )
    await remove.click()
    await question.getByRole(
      'button',
      { name: 'Keep' },
    ).click()
    expect(program.installed()).toBeDefined()

    await remove.click()
    await question.getByRole(
      'button',
      { name: 'Remove' },
    ).click()
    await install.waitFor()
    expect(program.installed()).toBeUndefined()
  },
)

test(
  'one click installs on another computer over ssh and shows each step; a refused user name can be typed once, with the line to paste below it',
  async () => {
    const here = await fakeVitals()
    const { usage } = await openMachines({ here })
    const homelab = await remoteComputer({ port: app.port() })
    homelab.letInOnly({ user: 'nina' })
    const release = homelab.holdSsh()
    await usage.getByRole(
      'button',
      { name: 'Add a machine' },
    ).click()
    const install = usage.getByRole(
      'button',
      { name: 'Install othrys-vitals on homelab' },
    )
    const step = usage.locator('[aria-current=step]')
    await install.click()
    await step.getByText('Copy the program').waitFor()
    expect(await install.isDisabled()).toBe(true)

    release()
    const user = usage.getByRole(
      'textbox',
      { name: 'User name on homelab' },
    )
    await user.waitFor()
    await usage.getByText('curl -fsS https://studio.tail1234.ts.net/vitals | sh').waitFor()
    await usage.getByText('Waiting for homelab').waitFor()
    expect(await step.count()).toBe(0)

    await user.fill('nina')
    await user.press('Enter')
    await usage.getByText('Added').waitFor()
    expect(await install.count()).toBe(0)
    expect(await user.count()).toBe(0)
    await until({
      what: 'both machines in the list',
      check: async () => await usage.getByRole(
        'button',
        { name: 'Open studio' },
      ).count() === 2,
    })
  },
)

test(
  'a problem while installing on another computer stays in its row, and Install tries again',
  async () => {
    const here = await fakeVitals()
    const { usage } = await openMachines({ here })
    const homelab = await remoteComputer({ port: app.port() })
    homelab.program.refuse({ why: 'Port 4748 already has an answer.' })
    await usage.getByRole(
      'button',
      { name: 'Add a machine' },
    ).click()
    const install = usage.getByRole(
      'button',
      { name: 'Install othrys-vitals on homelab' },
    )
    await install.click()
    await usage.getByRole('alert').getByText('Port 4748 already has an answer.')
      .waitFor()

    homelab.program.accept()
    await install.click()
    await usage.getByText('Added').waitFor()
    expect(await usage.getByRole('alert').count()).toBe(0)
  },
)

for (const phone of [
  false,
  true,
]) {
  test(
    `a step pins its time and searchable runs until released${phone ? ' by touch' : ''}`,
    async () => {
      const here = await fakeVitals({ history: 'filled' })
      const titan = await app.titan()
      await titan.startTask({ key: 'pinned' })
      const { id } = await titan.task({ key: 'pinned' })
      here.keepRuns({
        runs: [
          {
            name: 'Morning build',
            start: '2026-01-05T10:10:00Z',
            end: '2026-01-05T10:40:00Z',
          },
          {
            name: 'Morning checks',
            start: '2026-01-05T10:15:00Z',
            end: '2026-01-05T10:40:00Z',
          },
          {
            name: 'Othrys task',
            ref: id as string,
            start: '2026-01-05T10:15:00Z',
            end: '2026-01-05T10:40:00Z',
          },
          {
            name: 'Evening build',
            start: '2026-01-05T10:48:00Z',
          },
        ],
      })
      const {
        page,
        usage,
      } = await openMachines({
        here,
        phone,
      })
      await page.clock.install({ time: new Date('2026-01-05T11:00:00Z') })
      await openMachine({ usage })
      await chooseTime({
        usage,
        name: 'Hour',
      })
      await usage.locator('.machine-charts:not(.opacity-40)').waitFor()
      await rowOf({
        usage,
        title: 'Evening build',
      }).waitFor()
      const plot = usage.locator('[data-plot]').first()
      const chart = usage.getByRole(
        'group',
        {
          name: 'Timeline',
          exact: true,
        },
      )
      const moment = usage.locator('.machine-moment-time')
      const search = usage.getByRole(
        'combobox',
        { name: 'Search what ran here' },
      )
      const rows = usage.locator('.ran-row')
      const unpin = usage.getByRole(
        'button',
        { name: 'Unpin time' },
      )

      const clickStep = async ({ share = 0.5 }: { share?: number } = {}) => {
        const box = (await plot.boundingBox())!
        const position = {
          x: box.width * share,
          y: 20,
        }

        if (phone) {
          await plot.tap({ position })
        } else {
          await plot.click({ position })
        }
      }

      await clickStep()
      await unpin.waitFor()
      const time = await moment.innerText()
      expect(await rows.allTextContents()).toEqual([
        'Morning build',
        'Morning checks',
        'Task pinned',
      ])
      const over = (await plot.boundingBox())!
      await page.mouse.move(
        over.x + over.width * 0.9,
        over.y + 20,
      )
      await page.clock.runFor(100)
      expect(await moment.innerText()).toBe(time)
      await page.mouse.move(
        1,
        1,
      )
      await search.fill('build')
      expect(await moment.innerText()).toBe(time)
      expect(await rows.allTextContents()).toEqual(['Morning build'])
      await search.fill('Evening')
      expect(await rows.count()).toBe(0)
      await search.fill('')
      await rowOf({
        usage,
        title: 'Task pinned',
      }).click()
      await usage.getByRole(
        'button',
        { name: 'Open task' },
      ).waitFor()
      expect(await moment.innerText()).toBe(time)

      await clickStep({ share: 0.808 })
      await unpin.waitFor()
      await chart.getByText(
        '54 °C',
        { exact: true },
      ).waitFor()
      expect(await chart.getByText(
        '14 of 15',
        { exact: true },
      ).isVisible()).toBe(true)
      expect(await chart.getByText(
        '14 of 48 GB',
        { exact: true },
      ).isVisible()).toBe(true)
      await expect.poll(() => rows.allTextContents()).toEqual(['Evening build'])
      const keyboardTime = await moment.innerText()
      await chart.focus()
      await chart.press('ArrowLeft')
      await chart.getByText(
        '53 °C',
        { exact: true },
      ).waitFor()
      expect(await chart.getByText(
        '13 of 15',
        { exact: true },
      ).isVisible()).toBe(true)
      expect(await chart.getByText(
        '13 of 48 GB',
        { exact: true },
      ).isVisible()).toBe(true)
      await expect.poll(() => rows.allTextContents()).toEqual([])
      expect(await moment.innerText()).not.toBe(keyboardTime)
      expect(await unpin.isVisible()).toBe(true)
      await chart.press('ArrowRight')
      await chart.getByText(
        '54 °C',
        { exact: true },
      ).waitFor()
      expect(await chart.getByText(
        '14 of 15',
        { exact: true },
      ).isVisible()).toBe(true)
      expect(await chart.getByText(
        '14 of 48 GB',
        { exact: true },
      ).isVisible()).toBe(true)
      await expect.poll(() => rows.allTextContents()).toEqual(['Evening build'])
      expect(await moment.innerText()).toBe(keyboardTime)
      expect(await unpin.isVisible()).toBe(true)
      await clickStep()
      await expect.poll(() => rows.allTextContents()).toEqual([
        'Morning build',
        'Morning checks',
        'Task pinned',
      ])
      expect(await moment.innerText()).toBe(time)

      const reads = historiesAsked({ vitals: here })
      await page.clock.fastForward(2 * MINUTE_MS)
      await expect.poll(() => historiesAsked({ vitals: here })).toBeGreaterThan(reads)
      expect(await moment.innerText()).toBe(time)

      await search.press('Escape')
      await expect.poll(() => unpin.count()).toBe(0)
      await expect.poll(() => moment.innerText()).toBe('Now · 1 running')
      await expect.poll(() => rows.allTextContents()).toEqual([
        'Morning build',
        'Morning checks',
        'Task pinned',
        'Evening build',
      ])
      expect(await usage.isVisible()).toBe(true)
      await clickStep()
      await unpin.click()
      await expect.poll(() => unpin.count()).toBe(0)
      await expect.poll(() => moment.innerText()).toBe('Now · 1 running')
      await expect.poll(() => rows.allTextContents()).toEqual([
        'Morning build',
        'Morning checks',
        'Task pinned',
        'Evening build',
      ])
      await clickStep()
      await unpin.waitFor()
      await clickStep()
      await expect.poll(() => unpin.count()).toBe(0)
      await expect.poll(() => moment.innerText()).toBe('Now · 1 running')
      await expect.poll(() => rows.allTextContents()).toEqual([
        'Morning build',
        'Morning checks',
        'Task pinned',
        'Evening build',
      ])
      await clickStep()
      await clickStep({ share: 0.9 })
      expect(await rows.allTextContents()).toEqual(['Evening build'])
      await chooseTime({
        usage,
        name: '6 hours',
      })
      await expect.poll(() => chosenTime({ usage })).toBe('6 hours')
      await expect.poll(() => unpin.count()).toBe(0)
      await expect.poll(() => rows.allTextContents()).toEqual([
        'Morning build',
        'Morning checks',
        'Task pinned',
        'Evening build',
      ])
      await chooseTime({
        usage,
        name: 'Hour',
      })
      await expect.poll(() => chosenTime({ usage })).toBe('Hour')
      await expect.poll(() => unpin.count()).toBe(0)
      await expect.poll(() => rows.allTextContents()).toEqual([
        'Morning build',
        'Morning checks',
        'Task pinned',
        'Evening build',
      ])
      await chooseTime({
        usage,
        name: 'All time',
      })
      await usage.locator('.machine-charts:not(.opacity-40)').waitFor()
      const area = (await plot.boundingBox())!
      const y = area.y + 20
      await page.mouse.move(
        area.x + area.width * 0.7,
        y,
      )
      await page.mouse.down()
      await page.mouse.move(
        area.x + area.width * 0.3,
        y,
        { steps: 5 },
      )
      await page.mouse.up()
      expect(await unpin.count()).toBe(0)
    },
  )
}
