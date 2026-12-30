// Runs for: apps/web/src/schedules, apps/web/src/shared/ui/date-time.tsx, apps/web/src/shared/ui/chip-picker.tsx, apps/web/src/shared/time.ts, apps/web/src/hypnos, apps/web/src/shared/shortcuts.ts, apps/web/src/app, apps/web/src/connection/connection-requests.ts, apps/web/src/connection/connection-store.ts, apps/web/src/titan/titan-bar.tsx, apps/web/src/tasks/task-reference.tsx, apps/server/schedules, apps/server/cli/commands/schedule.ts, apps/server/connection, apps/server/app/server.ts, apps/server/app/server-daemon.ts
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import type { Locator, Page } from 'playwright-core'
import { beforeAll, beforeEach, expect, onTestFinished, test, vi } from 'vitest'
import { startOthrys, until, type Othrys, type Titan } from '../setup/othrys.ts'
import { focusFromPill, nextFrames, openTitan } from '../setup/browser/page.ts'
import { freezePageDate, useFakeClock } from '../setup/clock.ts'
import { removeScratch } from '../setup/scratch.ts'
import { workerLine } from '../setup/worker-log.ts'
import { recordSchedule } from '#schedules/files.ts'
import { readSchedules } from '#schedules/read.ts'
import type { Schedule, ScheduleRun } from '#schedules/model.ts'
import { othrysHome } from '#store/paths.ts'

const AT = '2027-01-01T12:00:00.000Z'
const ZONE = 'America/New_York'
const DAILY: Schedule['when'] = {
  kind: 'daily',
  firstDate: '2050-01-01',
  time: '09:00',
}
const FRAMES_PAST_A_LEFT_TOOLTIP = 30
const HOURS_FIELD = 'Hours between runs, 23 at most'
let app: Othrys

beforeAll(async () => {
  app = await startOthrys()
})
// KEEP: The page draws every Titan and schedule of the server, so those of earlier tests must be gone.
beforeEach(() => app.restart({
  whileStopped: () => removeScratch({
    path: join(
      othrysHome(),
      'schedules',
    ),
  }),
}))

const saved = ({ id }: { id: string }) =>
  readSchedules({ deleted: true }).find(row => row.id === id)!
const titled = ({ title }: { title: string }) => readSchedules()
  .find(row => row.schedule?.title === title)?.schedule

async function seed({
  titan,
  title = 'Review the guide',
  when = DAILY,
  action = {
    kind: 'reminder',
    text: 'Read it all',
  },
}: {
  titan: Titan
  title?: string
  when?: Schedule['when']
  action?: Schedule['action']
}) {
  const id = randomUUID()
  await titan.owner({
    args: [
      'schedule',
      '--id',
      id,
      '--save',
      JSON.stringify({
        title,
        enabled: true,
        action,
        when,
      }),
    ],
  })

  return id
}

function addRun({
  id,
  index = 0,
  ...run
}: {
  id: string
  index?: number
} & Partial<ScheduleRun>) {
  const at = new Date(Date.parse(AT) + index).toISOString()
  recordSchedule({
    saved: saved({ id }),
    actor: 'test',
    now: Date.parse(at),
    change: {
      t: 'schedule.run',
      run: {
        id: randomUUID(),
        scheduleId: id,
        generation: saved({ id }).schedule?.generation,
        dueAt: AT,
        recordedAt: at,
        late: false,
        status: 'due',
        ...run,
      },
    },
  })
}

const button = ({
  within,
  name,
}: {
  within: Locator | Page
  name: string | RegExp
}) => within.getByRole(
  'button',
  {
    name,
    exact: typeof name === 'string',
  },
)
const option = ({
  within,
  name,
}: {
  within: Locator | Page
  name: string | RegExp
}) => within.getByRole(
  'option',
  {
    name,
    exact: typeof name === 'string',
  },
)
const field = ({
  within,
  name,
}: {
  within: Locator | Page
  name: string | RegExp
}) => within.getByRole(
  'textbox',
  {
    name,
    exact: typeof name === 'string',
  },
)
const dialog = ({
  page,
  name = 'Schedules',
}: {
  page: Page
  name?: string
}) => page.getByRole(
  'dialog',
  {
    name,
    exact: true,
  },
)
const row = ({
  page,
  id,
}: {
  page: Page
  id: string
}) => page.locator(`article[data-schedule-id="${id}"]`)
const plain = ({ text }: { text: string }) => text.replaceAll(
  /\s+/g,
  ' ',
).trim()
const chipText = async ({
  within,
  name,
}: {
  within: Locator | Page
  name: RegExp
}) => plain({
  text: await button({
    within,
    name,
  }).innerText(),
})

const view = ({
  page,
  name,
}: {
  page: Page
  name: 'List' | 'Calendar' | 'History'
}) => page.getByRole(
  'tab',
  {
    name,
    exact: true,
  },
)
const run = ({
  page,
  text,
}: {
  page: Page
  text: string
}) => page.locator('[data-run-id]').filter({ hasText: text })

const nameOf = ({ id }: { id: string }) =>
  app.home().titans.find(titan => titan.id === id)!.name

async function countSent({
  page,
  flag,
  answered,
}: {
  page: Page
  flag: string
  answered?: Promise<void>
}) {
  const asked = new Set<string>()
  let count = 0
  await page.routeWebSocket(
    /\/ws(\?|$)/,
    socket => {
      const server = socket.connectToServer()
      socket.onMessage(message => {
        const sent = JSON.parse(String(message))

        if (sent.name === 'schedule' && sent.args?.includes(flag)) {
          count++
          asked.add(sent.id)
        }

        server.send(message)
      })
      server.onMessage(async message => {
        const received = JSON.parse(String(message))

        if (received.type === 'receipt' && asked.has(received.id)) {
          await answered
        }

        socket.send(message)
      })
    },
  )

  return () => count
}

function computerZone() {
  onTestFinished(() => {
    vi.unstubAllEnvs()
  })
  vi.stubEnv(
    'TZ',
    ZONE,
  )
}

async function openSchedules({
  titan,
  at,
  ...options
}: {
  titan: Titan
  at?: string
} & Omit<Parameters<typeof openTitan>[0], 'port' | 'titanId'>) {
  const page = await openTitan({
    port: app.port(),
    titanId: titan.id,
    timezone: 'Asia/Tokyo',
    locale: 'en-US',
    reducedMotion: true,
    ...options,
    beforeLoad: async ({ page }) => {
      if (at) {
        await freezePageDate({
          page,
          at,
        })
      }

      await options.beforeLoad?.({ page })
    },
  })
  await button({
    within: page,
    name: 'Schedules',
  }).click()

  return page
}

test(
  'a worker is created with a searched project, a level, chosen days and a second time, and named by its first line',
  async () => {
    computerZone()
    useFakeClock({
      now: AT,
      dateOnly: true,
    })
    const titan = await app.titan()
    const project = titan.folder({ name: 'Atlas' })
    await titan.owner({
      args: [
        'project',
        'add',
        titan.folder({ name: 'Borea' }),
      ],
    })
    await titan.owner({
      args: [
        'project',
        'add',
        project,
      ],
    })
    const page = await openSchedules({
      titan,
      at: AT,
    })
    await button({
      within: page,
      name: 'New',
    }).click()
    const form = dialog({
      page,
      name: 'New schedule',
    })
    await field({
      within: form,
      name: 'What should the worker do?',
    }).fill('Update the packages\nOpen one pull request')
    await nextFrames({
      page,
      count: 2,
    })
    expect(await button({
      within: form,
      name: 'Create',
    }).isDisabled()).toBe(true)
    await button({
      within: form,
      name: 'Project: Choose a project',
    }).click()
    await page.getByRole(
      'combobox',
      {
        name: 'Search projects',
        exact: true,
      },
    ).fill('atl')
    await page.keyboard.press('Enter')
    await until({
      what: 'the found project on its chip',
      check: async () => await button({
        within: form,
        name: 'Project: Atlas',
      }).count() === 1,
    })
    await button({
      within: form,
      name: /^Agent: Medium/,
    }).click()
    await option({
      within: form,
      name: 'Hard',
    }).click()
    await button({
      within: form,
      name: /^Repeat/,
    }).click()
    await field({
      within: form,
      name: HOURS_FIELD,
    }).fill('100')
    expect(await field({
      within: form,
      name: HOURS_FIELD,
    }).inputValue()).toBe('23')
    await option({
      within: form,
      name: 'Every chosen day',
    }).click()
    expect(await form.getByRole(
      'listbox',
      { name: 'Days' },
    ).getByRole(
      'option',
      { selected: true },
    )
      .count()).toBe(7)

    for (const day of [
      'Sunday',
      'Saturday',
    ]) {
      await option({
        within: form,
        name: day,
      }).click()
    }

    await option({
      within: form,
      name: /^9:30\sAM$/,
    }).click()
    await button({
      within: form,
      name: 'Add another time',
    }).click()
    await until({
      what: 'both times on their chips',
      check: async () => await button({
        within: form,
        name: /^Days and time/,
      }).count() === 2,
    })
    const chips = await button({
      within: form,
      name: /^Days and time/,
    }).allInnerTexts()
    expect(await form.getByRole(
      'listbox',
      { name: 'Days' },
    ).count()).toBe(0)
    expect(await chipText({
      within: form,
      name: /^Repeat/,
    })).toBe('Every chosen day')
    expect(chips.map(text => plain({ text }))).toEqual([
      'Mon–Fri 9:30 AM',
      'Sun, Sat 11:00 AM',
    ])
    await button({
      within: form,
      name: 'Create',
    }).click()
    const schedule = await until({
      what: 'the created worker',
      check: () => titled({ title: 'Update the packages' }),
    })
    expect(schedule).toMatchObject({
      titanId: titan.id,
      when: {
        kind: 'weekdays',
        firstDate: '2027-01-01',
        time: '09:30',
        days: [
          1,
          2,
          3,
          4,
          5,
        ],
        also: [
          {
            days: [
              0,
              6,
            ],
            time: '11:00',
          },
        ],
      },
      action: {
        kind: 'worker',
        instructions: 'Update the packages\nOpen one pull request',
        project,
        level: 'hard',
      },
    })
    await row({
      page,
      id: schedule.id,
    }).waitFor()
    expect(plain({
      text: await row({
        page,
        id: schedule.id,
      }).innerText(),
    })).toContain('Mon–Fri 9:30 AM · Sun, Sat 11:00 AM')
  },
)

test(
  'a message goes to another Titan, moves to this one, is switched off and deleted on its block and comes back with Show deleted',
  async () => {
    const titan = await app.titan()
    const other = await app.titan()
    const kept = await seed({
      titan,
      title: 'Kept message',
    })
    const page = await openSchedules({ titan })
    await button({
      within: page,
      name: 'New',
    }).click()
    const form = dialog({
      page,
      name: 'New schedule',
    })
    await button({
      within: form,
      name: /^Who gets it/,
    }).click()
    const names = await form.getByRole('option').allInnerTexts()
    expect(names[0]).toBe('New worker')
    await option({
      within: form,
      name: nameOf(other),
    }).click()
    expect(await button({
      within: form,
      name: /^Project/,
    }).count()).toBe(0)
    await field({
      within: form,
      name: /^Message /,
    }).fill('Look at the invoices')
    await button({
      within: form,
      name: 'Create',
    }).click()
    const schedule = await until({
      what: 'the message for the other Titan',
      check: () => titled({ title: 'Look at the invoices' }),
    })
    expect(schedule).toMatchObject({
      titanId: other.id,
      action: {
        kind: 'reminder',
        text: 'Look at the invoices',
      },
    })
    const { id } = schedule
    await button({
      within: page,
      name: 'Look at the invoices',
    }).click()
    await button({
      within: page,
      name: /^Who gets it/,
    }).click()
    await option({
      within: page,
      name: nameOf(titan),
    }).click()
    await until({
      what: 'the message moved to this Titan',
      check: () => saved({ id }).schedule?.titanId === titan.id,
    })
    await button({
      within: page,
      name: 'Back to Schedules',
    }).click()
    await row({
      page,
      id,
    }).getByRole('switch')
      .click()
    await until({
      what: 'the message switched off',
      check: () => saved({ id }).schedule?.enabled === false,
    })
    await button({
      within: page,
      name: 'Delete Look at the invoices',
    }).click()
    await button({
      within: dialog({
        page,
        name: 'Delete Look at the invoices?',
      }),
      name: 'Delete',
    }).click()
    await until({
      what: 'the deleted row gone',
      check: async () => saved({ id }).deleted && await row({
        page,
        id,
      }).count() === 0,
    })
    await button({
      within: page,
      name: 'Filter',
    }).click()
    await page.getByRole(
      'switch',
      { name: 'Show deleted' },
    ).click()
    await until({
      what: 'the deleted message found again',
      check: async () => await row({
        page,
        id,
      }).getByText(/^Deleted · /)
        .count() === 1,
    })
    await button({
      within: page,
      name: 'Titan: all',
    }).click()
    await option({
      within: page,
      name: nameOf(other),
    }).click()
    await until({
      what: 'no schedule of the other Titan',
      check: async () => await page.getByText(
        'No schedules match.',
        { exact: true },
      ).isVisible(),
    })
    await page.keyboard.press('Escape')
    await button({
      within: page.getByRole(
        'group',
        { name: 'Active filters' },
      ),
      name: `Remove the filter ${nameOf(other)}`,
    }).click()
    await row({
      page,
      id: kept,
    }).waitFor()
  },
)

test(
  'a new one-time entry starts at the next whole hour, skips one under ten minutes away, advances while untouched and keeps a chosen time that passes',
  async () => {
    computerZone()
    const stamp = ({ time }: { time: string }) => `2027-01-01T${time}Z`
    const clock = useFakeClock({
      now: stamp({ time: '17:30:00.000' }),
      dateOnly: true,
    })
    const titan = await app.titan()
    const page = await openSchedules({
      titan,
      at: stamp({ time: '17:30:00.000' }),
    })
    const form = dialog({
      page,
      name: 'New schedule',
    })
    const shown = () => chipText({
      within: form,
      name: /^Date and time/,
    })
    const text = () => field({
      within: form,
      name: /^Message /,
    })
    const create = button({
      within: form,
      name: 'Create',
    })
    const passed = form.getByRole('alert').filter({ hasText: 'That time has passed' })

    const moveClock = async ({ at }: { at: string }) => {
      clock.set({ at })
      await freezePageDate({
        page,
        at,
      })
    }

    const chooseTime = async ({ time }: { time: string }) => {
      await button({
        within: form,
        name: /^Date and time/,
      }).click()
      await field({
        within: form,
        name: `Time in ${ZONE}`,
      }).fill(time)
      await page.keyboard.press('Escape')
    }

    for (const start of [
      {
        at: stamp({ time: '17:30:00.000' }),
        shows: 'today 1:00 PM',
      },
      {
        at: stamp({ time: '17:50:00.000' }),
        shows: 'today 1:00 PM',
      },
      {
        at: stamp({ time: '17:50:00.001' }),
        shows: 'today 2:00 PM',
      },
      {
        at: stamp({ time: '04:50:30.000' }),
        shows: 'tomorrow 1:00 AM',
      },
    ]) {
      await moveClock(start)
      await button({
        within: page,
        name: 'New',
      }).click()
      expect(await shown()).toBe(start.shows)
      await button({
        within: form,
        name: 'Back to Schedules',
      }).click()
    }

    await moveClock({ at: stamp({ time: '17:30:00.000' }) })
    await button({
      within: page,
      name: 'New',
    }).click()
    await text().fill('Stretch')
    await moveClock({ at: stamp({ time: '18:00:00.000' }) })
    await until({
      what: 'the untouched start moving on',
      check: async () => await shown() === 'today 2:00 PM',
    })
    expect(await form.getByRole('alert').count()).toBe(0)
    await chooseTime({ time: '3:00 PM' })
    await until({
      what: 'the chosen time ready',
      check: () => create.isEnabled(),
    })
    await moveClock({ at: stamp({ time: '20:00:00.000' }) })
    await until({
      what: 'the chosen time said to have passed',
      check: async () => await passed.count() === 1,
    })
    expect(await shown()).toBe('today 3:00 PM')
    expect(await text().textContent()).toBe('Stretch')
    expect(await create.isDisabled()).toBe(true)
    await chooseTime({ time: '4:00 PM' })
    await until({
      what: 'the later time ready',
      check: async () => await passed.count() === 0 && await create.isEnabled(),
    })
    await create.click()
    const stretch = await until({
      what: 'the kept draft saved',
      check: () => titled({ title: 'Stretch' }),
    })
    expect(stretch.when).toEqual({
      kind: 'once',
      at: '2027-01-01T21:00:00.000Z',
    })
    await moveClock({ at: '2027-11-07T05:20:00.000Z' })
    await button({
      within: page,
      name: 'New',
    }).click()
    await text().fill('Keep the repeated hour')
    await chooseTime({ time: '1:30 AM' })
    await until({
      what: 'the first of the two moments placed',
      check: () => create.isEnabled(),
    })
    await moveClock({ at: '2027-11-07T06:10:00.000Z' })
    await until({
      what: 'the first moment staying passed while the clock repeats',
      check: async () => await passed.count() === 1,
    })
    expect(await create.isDisabled()).toBe(true)
  },
)

test(
  'a refused creation keeps its draft, and an edit whose answer is lost is saved once the page is back',
  async () => {
    computerZone()
    const clock = useFakeClock({
      now: AT,
      dateOnly: true,
    })
    const titan = await app.titan()
    const id = await seed({
      titan,
      title: 'Ring the bell',
    })
    let losesNext = false
    let down = false
    const page = await openSchedules({
      titan,
      at: AT,
      beforeLoad: async ({ page }) => {
        await page.routeWebSocket(
          /\/ws(\?|$)/,
          socket => {
            if (down) {
              void socket.close()

              return
            }

            const server = socket.connectToServer()
            let lost: string | undefined
            socket.onMessage(message => {
              const sent = JSON.parse(String(message))

              if (losesNext && sent.name === 'schedule' && sent.args?.includes('--change')) {
                lost = sent.id
                losesNext = false
              }

              server.send(message)
            })
            server.onMessage(message => {
              const received = JSON.parse(String(message))

              if (lost && received.id === lost && received.type === 'receipt') {
                down = true
                void socket.close()

                return
              }

              socket.send(message)
            })
          },
        )
      },
    })
    await button({
      within: page,
      name: 'New',
    }).click()
    const form = dialog({
      page,
      name: 'New schedule',
    })
    await field({
      within: form,
      name: /^Message /,
    }).fill('Review the result')
    const create = button({
      within: form,
      name: 'Create',
    })
    await until({
      what: 'the time placed',
      check: () => create.isEnabled(),
    })
    clock.set({ at: '2027-01-01T15:00:00.000Z' })
    await create.click()
    await until({
      what: 'the refusal',
      check: async () => await page.getByRole('alert').filter({ hasText: 'future date and time' })
        .count() === 1,
    })
    expect(await field({
      within: form,
      name: /^Message /,
    }).textContent()).toBe('Review the result')
    expect(titled({ title: 'Review the result' })).toBeUndefined()
    clock.set({ at: AT })
    await button({
      within: form,
      name: 'Back to Schedules',
    }).click()
    await button({
      within: page,
      name: 'Ring the bell',
    }).click()
    losesNext = true
    await button({
      within: page,
      name: /^Days and time/,
    }).click()
    await option({
      within: page,
      name: /^9:15\sAM$/,
    }).click()
    await until({
      what: 'the edit saved though its answer was lost',
      check: () => down && saved({ id }).schedule?.when,
    })
    down = false
    await until({
      what: 'the page showing the saved time without a doubt',
      check: async () => await page.locator('[data-pending]').count() === 0 && await chipText({
        within: page,
        name: /^Days and time/,
      }) === '9:15 AM',
    })
    expect(saved({ id }).schedule?.when).toMatchObject({
      kind: 'daily',
      time: '09:15',
    })
  },
)

test(
  'opening and leaving the fields of an unchanged past one-time entry sends no save',
  async () => {
    computerZone()
    const clock = useFakeClock({
      now: AT,
      dateOnly: true,
    })
    const titan = await app.titan()
    const id = await seed({
      titan,
      title: 'Past message',
      when: {
        kind: 'once',
        at: '2027-01-01T13:00:00.000Z',
      },
    })
    clock.set({ at: '2027-01-01T14:00:00.000Z' })
    let saves = () => 0
    const page = await openSchedules({
      titan,
      at: '2027-01-01T14:00:00.000Z',
      beforeLoad: async ({ page }) => {
        saves = await countSent({
          page,
          flag: '--change',
        })
      },
    })
    await view({
      page,
      name: 'History',
    }).click()
    await button({
      within: page,
      name: 'Past message',
    }).click()
    expect(await chipText({
      within: page,
      name: /^Date and time/,
    })).toBe('today 8:00 AM')
    await field({
      within: page,
      name: 'Title',
    }).focus()
    await page.keyboard.press('Tab')
    await page.keyboard.press('Tab')
    await nextFrames({
      page,
      count: 2,
    })
    expect(saves()).toBe(0)
    expect(await page.getByRole('alert').count()).toBe(0)
    expect(saved({ id }).schedule?.when).toEqual({
      kind: 'once',
      at: '2027-01-01T13:00:00.000Z',
    })
  },
)

test(
  'an edit is kept by leaving at once, beside what changed elsewhere, and never brings a deleted entry back',
  async () => {
    const titan = await app.titan()
    const kept = await seed({
      titan,
      title: 'Kept message',
    })
    const id = await seed({
      titan,
      title: 'Read it all',
    })
    const page = await openSchedules({ titan })
    const open = dialog({ page })
    const text = field({
      within: open,
      name: /^Message /,
    })
    await button({
      within: page,
      name: 'Read it all',
    }).click()
    await text.fill('Read the first half')
    await titan.owner({
      args: [
        'schedule',
        '--id',
        id,
        '--save',
        JSON.stringify({
          title: 'Read it all',
          enabled: true,
          action: {
            kind: 'reminder',
            text: 'Read it all',
          },
          when: {
            ...DAILY,
            time: '10:30',
          },
        }),
      ],
    })
    await until({
      what: 'the time changed elsewhere',
      check: async () => await chipText({
        within: open,
        name: /^Days and time/,
      }) === '10:30 AM',
    })
    await page.keyboard.press('Escape')
    const both = await until({
      what: 'the text kept by leaving, and the name that follows it',
      check: () => titled({ title: 'Read the first half' }),
    })
    expect(both).toMatchObject({
      id,
      action: { text: 'Read the first half' },
      when: { time: '10:30' },
    })
    await page.keyboard.press('Alt+KeyK')

    for (const words of [
      'Written elsewhere',
      'Written elsewhere again',
    ]) {
      await titan.owner({
        args: [
          'schedule',
          '--id',
          id,
          '--change',
          JSON.stringify({
            action: {
              kind: 'reminder',
              text: words,
            },
          }),
        ],
      })
      await until({
        what: `the open form showing “${words}”`,
        check: async () => await text.textContent() === words,
      })
    }

    await text.fill('Typed too late')
    await titan.owner({
      args: [
        'schedule',
        '--id',
        id,
        '--delete',
      ],
    })
    await row({
      page,
      id: kept,
    }).getByRole('switch')
      .click()
    await until({
      what: 'a later command answered',
      check: () => saved({ id: kept }).schedule?.enabled === false,
    })
    expect(saved({ id }).deleted).toBe(true)
  },
)

test(
  'typed hours and a typed time are saved once, when their panel closes, and a new repeat keeps the time and starts today',
  async () => {
    computerZone()
    useFakeClock({
      now: AT,
      dateOnly: true,
    })
    const titan = await app.titan()
    const id = await seed({
      titan,
      title: 'Far away message',
      when: {
        kind: 'once',
        at: '2050-03-01T20:00:00.000Z',
      },
    })
    let saves = () => 0
    const page = await openSchedules({
      titan,
      at: AT,
      beforeLoad: async ({ page }) => {
        saves = await countSent({
          page,
          flag: '--change',
        })
      },
    })
    const open = dialog({ page })
    await button({
      within: page,
      name: 'Far away message',
    }).click()

    const typeAndClose = async ({
      chip,
      name,
      values,
    }: {
      chip: RegExp
      name: string
      values: string[]
    }) => {
      const before = saves()
      await button({
        within: open,
        name: chip,
      }).click()

      for (const value of values) {
        await field({
          within: open,
          name,
        }).fill(value)
        await nextFrames({
          page,
          count: 2,
        })
      }

      expect(saves()).toBe(before)
      await page.keyboard.press('Escape')
      await until({
        what: `${name} saved`,
        check: () => saves() > before,
      })
      expect(saves()).toBe(before + 1)
    }

    await typeAndClose({
      chip: /^Repeat/,
      name: HOURS_FIELD,
      values: [
        '1',
        '12',
      ],
    })
    await until({
      what: 'every 12 hours from today at the same time',
      check: () => JSON.stringify(saved({ id }).schedule?.when) === JSON.stringify({
        kind: 'interval',
        firstAt: '2027-01-01T20:00:00.000Z',
        hours: 12,
      }),
    })
    await button({
      within: open,
      name: /^Repeat/,
    }).click()
    await field({
      within: open,
      name: HOURS_FIELD,
    }).fill('')
    await page.keyboard.press('Escape')
    await open.getByRole('alert').waitFor()
    await field({
      within: open,
      name: /^Message /,
    }).fill('Kept beside a time that cannot be')
    await page.keyboard.press('Tab')
    await until({
      what: 'the text saved while the time is refused',
      check: () => JSON.stringify(saved({ id }).schedule?.action).includes('Kept beside'),
    })
    expect(saved({ id }).schedule?.when).toMatchObject({ hours: 12 })
    await typeAndClose({
      chip: /^Repeat/,
      name: HOURS_FIELD,
      values: ['11'],
    })
    await typeAndClose({
      chip: /^First run/,
      name: `Time in ${ZONE}`,
      values: [
        '4:00 PM',
        '5:00 PM',
      ],
    })
    await button({
      within: open,
      name: /^Repeat/,
    }).click()
    await option({
      within: open,
      name: 'Every chosen day',
    }).click()
    await until({
      what: 'every day at the typed time',
      check: () => saved({ id }).schedule?.when.kind === 'daily',
    })
    expect(saved({ id }).schedule?.when).toEqual({
      kind: 'daily',
      firstDate: '2027-01-01',
      time: '17:00',
    })
  },
)

test(
  'a worker becomes a message for another Titan in one save, and a message a worker once it has a project',
  async () => {
    const titan = await app.titan()
    const other = await app.titan()
    const project = titan.folder({ name: 'Carpo' })

    for (const folder of [
      project,
      titan.folder({ name: 'Delos' }),
    ]) {
      await titan.owner({
        args: [
          'project',
          'add',
          folder,
        ],
      })
    }

    const id = await seed({
      titan,
      title: 'Weekly look',
      action: {
        kind: 'worker',
        instructions: 'Read it all',
        project,
        level: 'medium',
      },
    })
    let saves = () => 0
    const page = await openSchedules({
      titan,
      beforeLoad: async ({ page }) => {
        saves = await countSent({
          page,
          flag: '--change',
        })
      },
    })
    const open = dialog({ page })
    const title = field({
      within: open,
      name: 'Title',
    })

    const giveTo = async ({ name }: { name: string }) => {
      await button({
        within: open,
        name: /^Who gets it/,
      }).click()
      await option({
        within: open,
        name,
      }).click()
    }

    await button({
      within: page,
      name: 'Weekly look',
    }).click()
    await giveTo({ name: nameOf(other) })
    await until({
      what: 'the message with the other Titan',
      check: () => saved({ id }).schedule?.titanId === other.id,
    })
    expect(saved({ id }).schedule?.action).toEqual({
      kind: 'reminder',
      text: 'Read it all',
    })
    expect(saves()).toBe(1)
    await title.fill('Moved look')
    await page.keyboard.press('Enter')
    expect(await field({
      within: open,
      name: /^Message /,
    }).evaluate(text => text === document.activeElement)).toBe(true)
    await until({
      what: 'the open editor saving with the other Titan',
      check: () => titled({ title: 'Moved look' })?.titanId === other.id,
    })
    await giveTo({ name: nameOf(titan) })
    await until({
      what: 'the message back with this Titan',
      check: () => saved({ id }).schedule?.titanId === titan.id,
    })
    await giveTo({ name: 'New worker' })
    await button({
      within: open,
      name: 'Project: Choose a project',
    }).click()
    await option({
      within: open,
      name: 'Carpo',
    }).click()
    await until({
      what: 'the worker with its project',
      check: () => saved({ id }).schedule?.action.kind === 'worker',
    })
    expect(titled({ title: 'Moved look' })?.action).toMatchObject({
      instructions: 'Read it all',
      project,
    })
    expect(saves()).toBe(4)
    expect(await open.getByRole('alert').count()).toBe(0)
  },
)

test(
  'an image still loading holds the text back, which is saved once the upload ends',
  async () => {
    const titan = await app.titan()
    const id = await seed({ titan })
    const upload = Promise.withResolvers<void>()
    let saves = () => 0
    const page = await openSchedules({
      titan,
      beforeLoad: async ({ page }) => {
        saves = await countSent({
          page,
          flag: '--change',
        })
        await page.route(
          '**/attachments',
          async route => {
            await upload.promise
            await route.fulfill({
              status: 507,
              json: { error: 'No space left for the image.' },
            })
          },
        )
      },
    })
    const open = dialog({ page })
    const text = field({
      within: open,
      name: /^Message /,
    })
    await button({
      within: page,
      name: 'Review the guide',
    }).click()
    await text.fill('Look at this ')
    await text.evaluate(field => {
      const clipboardData = new DataTransfer()
      clipboardData.items.add(new File(
        ['image'],
        'shot.png',
        { type: 'image/png' },
      ))
      field.dispatchEvent(new ClipboardEvent(
        'paste',
        {
          bubbles: true,
          cancelable: true,
          clipboardData,
        },
      ))
    })
    await text.locator('[data-source*="/pending-image/"]').waitFor()
    await field({
      within: open,
      name: 'Title',
    }).focus()
    await nextFrames({
      page,
      count: 2,
    })
    expect(saves()).toBe(0)
    await button({
      within: open,
      name: /^Days and time/,
    }).click()
    await open.getByRole(
      'textbox',
      { name: /^Time in/ },
    ).fill('1:00 AM')
    upload.resolve()
    await until({
      what: 'one save after the upload',
      check: () => saves() === 1,
    })
    await until({
      what: 'the settled text on disk',
      check: () => {
        const action = saved({ id }).schedule?.action

        return action?.kind === 'reminder' && action.text.trim() === 'Look at this'
      },
    })
    expect(saved({ id }).schedule?.when).toMatchObject({ time: '09:00' })
    await page.keyboard.press('Escape')
    await until({
      what: 'the typed time saved with its panel closed',
      check: () => JSON.stringify(saved({ id }).schedule?.when).includes('01:00'),
    })
  },
)

test(
  'a late answer to Create leaves the next draft open',
  async () => {
    const titan = await app.titan()
    const answer = Promise.withResolvers<void>()
    const page = await openSchedules({
      titan,
      beforeLoad: async ({ page }) => {
        await countSent({
          page,
          flag: '--save',
          answered: answer.promise,
        })
      },
    })
    const form = dialog({
      page,
      name: 'New schedule',
    })
    const text = field({
      within: form,
      name: /^Message /,
    })
    const create = button({
      within: form,
      name: 'Create',
    })
    await button({
      within: page,
      name: 'New',
    }).click()
    await text.fill('First of two')
    await until({
      what: 'the first ready',
      check: () => create.isEnabled(),
    })
    await create.click()
    await until({
      what: 'the first saved',
      check: () => titled({ title: 'First of two' }),
    })
    await button({
      within: form,
      name: 'Back to Schedules',
    }).click()
    await button({
      within: page,
      name: 'New',
    }).click()
    await text.fill('Second of two')
    answer.resolve()
    await until({
      what: 'the first settled',
      check: async () => await page.locator('[data-pending]').count() === 0,
    })
    expect(await text.textContent()).toBe('Second of two')
    await until({
      what: 'the second ready',
      check: () => create.isEnabled(),
    })
    await create.click()
    await until({
      what: 'both saved',
      check: () => titled({ title: 'Second of two' }) && titled({ title: 'First of two' }),
    })
  },
)

test(
  'a run that another Titan started opens its task there',
  async () => {
    const titan = await app.titan()
    const other = await app.titan()
    const id = await seed({ titan: other })
    await other.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--key',
        'scheduled-elsewhere',
        '--title',
        'Scheduled elsewhere',
        '--brief',
        'Synthetic task.',
      ],
    })
    const made = await other.task({ key: 'scheduled-elsewhere' })
    addRun({
      id,
      status: 'started',
      taskId: made.id,
    })
    const page = await openSchedules({ titan })
    await button({
      within: page,
      name: 'Review the guide',
    }).click()
    await run({
      page,
      text: 'Not started',
    }).click()
    await until({
      what: 'the task open with its own Titan',
      check: async () => page.url().includes(`/titan/${other.id}/`)
        && await page.locator(`[data-titan-workspace="${other.id}"] [data-task="${made.id}"][data-tab]`).count() > 0,
    })
  },
)

test(
  'Alt+K opens the window, search narrows the list and a hidden bar keeps the draft',
  async () => {
    const titan = await app.titan()
    const plants = await seed({
      titan,
      title: 'Water the plants',
    })
    const guide = await seed({ titan })
    const page = await openTitan({
      port: app.port(),
      titanId: titan.id,
      reducedMotion: true,
    })
    await button({
      within: page,
      name: 'Schedules',
    }).waitFor()
    await nextFrames({
      page,
      count: 2,
    })
    await page.keyboard.press('Alt+KeyK')
    await row({
      page,
      id: guide,
    }).waitFor()
    await page.getByRole(
      'combobox',
      {
        name: 'Search schedules',
        exact: true,
      },
    ).fill('plants')
    await until({
      what: 'the list narrowed to the match',
      check: async () => await row({
        page,
        id: guide,
      }).count() === 0,
    })
    expect(await row({
      page,
      id: plants,
    }).isVisible()).toBe(true)
    await page.keyboard.press('Escape')
    await page.keyboard.press('Escape')
    await page.keyboard.press('ControlOrMeta+KeyS')
    await page.mouse.move(
      700,
      500,
    )
    await page.keyboard.press('Alt+KeyK')
    await button({
      within: page,
      name: 'New',
    }).click()
    const form = dialog({
      page,
      name: 'New schedule',
    })
    const text = field({
      within: form,
      name: /^Message /,
    })
    await text.fill('Draft survives')
    await page.mouse.move(
      700,
      2,
    )
    await page.mouse.move(
      700,
      500,
    )
    expect(await form.isVisible()).toBe(true)
    expect(await text.textContent()).toBe('Draft survives')
  },
)

test(
  'the list and New keep one frame inside a phone and a desktop, and no chip or panel runs out of it',
  async () => {
    const titan = await app.titan()
    await seed({
      titan,
      title: 'A schedule with a long name that has to be cut on a phone',
      when: {
        kind: 'weekdays',
        firstDate: '2050-01-01',
        time: '09:00',
        days: [
          1,
          2,
          3,
          4,
          5,
        ],
        also: [
          {
            days: [6],
            time: '11:00',
          },
        ],
      },
    })

    for (const width of [
      360,
      390,
      1440,
    ]) {
      const page = await openSchedules({
        titan,
        viewport: {
          width,
          height: 900,
        },
        touch: width < 1440,
      })
      const list = dialog({ page })
      const frame = (await list.boundingBox())!
      const inside = ({ box }: {
        box: {
          x: number
          width: number
        } | null
      }) => !!box && box.x >= 0 && box.x + box.width <= width
      const noSideways = ({ of }: { of: Locator }) =>
        of.evaluate(element => element.scrollWidth <= element.clientWidth)
      expect(inside({ box: frame })).toBe(true)
      expect(frame.y + frame.height).toBeLessThanOrEqual(900)
      expect(await noSideways({ of: list })).toBe(true)
      await button({
        within: page,
        name: 'New',
      }).click()
      const form = dialog({
        page,
        name: 'New schedule',
      })
      const next = (await form.boundingBox())!
      expect(next.width).toBe(frame.width)
      expect(next.height).toBe(frame.height)

      for (const name of [
        /^Who gets it/,
        /^Repeat/,
        /^Date and time/,
      ]) {
        await button({
          within: form,
          name,
        }).click()
        expect(inside({ box: await page.locator('.popover-panel').boundingBox() })).toBe(true)
        await page.keyboard.press('Escape')
      }

      expect(await noSideways({ of: form })).toBe(true)
      await page.context().close()
    }
  },
)

test(
  'an entry whose Titan was removed stays listed with its reason and can move or be deleted',
  async () => {
    const titan = await app.titan()
    const id = await seed({
      titan,
      title: 'Orphaned message',
    })
    const other = await seed({
      titan,
      title: 'Rescued message',
    })

    for (const lost of [
      id,
      other,
    ]) {
      recordSchedule({
        saved: saved({ id: lost }),
        now: Date.parse(AT),
        actor: 'othrys',
        change: {
          t: 'schedule.saved',
          schedule: {
            ...saved({ id: lost }).schedule!,
            titanId: 'removed-titan',
          },
        },
      })
    }

    const page = await openSchedules({ titan })
    await until({
      what: 'the entry listed once with its reason',
      check: async () => await row({
        page,
        id,
      }).getByText(
        'Titan was removed',
        { exact: true },
      )
        .count() === 1,
    })
    await button({
      within: page,
      name: 'Rescued message',
    }).click()
    expect(await button({
      within: page,
      name: /^Who gets it/,
    }).count()).toBe(0)
    await page.getByRole(
      'combobox',
      {
        name: 'Move to Titan',
        exact: true,
      },
    ).click()
    await option({
      within: page,
      name: nameOf(titan),
    }).click()
    await until({
      what: 'the rescued message with its new Titan',
      check: () => saved({ id: other }).schedule?.titanId === titan.id,
    })
    await button({
      within: page,
      name: 'Delete Orphaned message',
    }).click()
    await button({
      within: dialog({
        page,
        name: 'Delete Orphaned message?',
      }),
      name: 'Delete',
    }).click()
    await until({
      what: 'the confirmed delete',
      check: () => saved({ id }).deleted,
    })
  },
)

test(
  'an entry link opens its schedule with the last five runs, history expands and folds back, and a run opens its task',
  async () => {
    const titan = await app.titan()
    const id = await seed({ titan })
    await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--key',
        'scheduled-result',
        '--title',
        'Saved scheduled task',
        '--brief',
        'Synthetic task.',
      ],
    })
    const made = await titan.task({ key: 'scheduled-result' })

    for (let index = 0; index < 54; index++) {
      addRun({
        id,
        index,
      })
    }

    let reads = () => 0
    const page = await openTitan({
      port: app.port(),
      titanId: titan.id,
      reducedMotion: true,
      beforeLoad: async ({ page }) => {
        reads = await countSent({
          page,
          flag: '--before',
        })
      },
    })
    await button({
      within: page,
      name: 'Schedules',
    }).click()
    await row({
      page,
      id,
    }).waitFor()
    expect(reads()).toBe(0)
    await page.goto(`http://127.0.0.1:${app.port()}/titan/${titan.id}/?schedule=${id}`)
    const runs = page.locator('[data-run-id]')
    await until({
      what: 'the last five runs',
      check: async () => await runs.count() === 5,
    })
    expect(new URL(page.url()).searchParams.has('schedule')).toBe(false)
    addRun({
      id,
      index: 60,
      status: 'started',
      late: true,
      taskId: made.id,
    })
    await until({
      what: 'a run arriving live on top',
      check: async () => plain({ text: await runs.first().innerText() }).includes(', late Not started'),
    })
    expect(await runs.count()).toBe(5)
    await button({
      within: page,
      name: 'See full history',
    }).click()
    await until({
      what: 'every run, older pages included',
      check: async () => {
        await page.getByText('Loading older runs…').evaluateAll(({ 0: line }) => line?.scrollIntoView())

        return await runs.count() === 55
      },
    })
    await button({
      within: page,
      name: 'See latest runs',
    }).press('Enter')
    await until({
      what: 'the history folded back to five runs',
      check: async () => await runs.count() === 5,
    })
    await button({
      within: page,
      name: 'See full history',
    }).press('Space')
    await until({
      what: 'the full history opened again',
      check: async () => await runs.count() === 55,
    })
    await runs.first().click()
    await until({
      what: 'the task of the run',
      check: async () => await page.locator(`[data-task="${made.id}"][data-tab]`).count() > 0,
    })
    await page.goto(`http://127.0.0.1:${app.port()}/titan/${titan.id}/?schedule=${randomUUID()}`)
    await until({
      what: 'a missing entry returning to the list',
      check: async () => await page.getByText(
        'This schedule is no longer available.',
        { exact: true },
      ).isVisible(),
    })
  },
)

test(
  'the calendar shows past and coming runs by week, month and day, opens a schedule or a task from them and keeps the filters',
  async () => {
    computerZone()
    const clock = useFakeClock({
      now: '2027-01-05T15:00:00.000Z',
      dateOnly: true,
    })
    const titan = await app.titan()
    const other = await app.titan()
    const daily = await seed({
      titan,
      title: 'Daily look',
      when: {
        kind: 'daily',
        firstDate: '2027-01-06',
        time: '09:00',
      },
    })
    await seed({
      titan: other,
      title: 'Often checked',
      when: {
        kind: 'interval',
        firstAt: '2027-01-06T05:00:00.000Z',
        hours: 6,
      },
    })
    await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--key',
        'calendar-result',
        '--title',
        'Made by a run',
        '--brief',
        'Synthetic task.',
      ],
    })
    const made = await titan.task({ key: 'calendar-result' })
    addRun({
      id: daily,
      dueAt: '2027-01-04T14:00:00.000Z',
      status: 'started',
      taskId: made.id,
    })
    clock.set({ at: '2027-01-05T15:00:00.000Z' })
    const page = await openSchedules({
      titan,
      at: '2027-01-05T15:00:00.000Z',
    })
    const day = ({ date }: { date: string }) => page.getByRole(
      'group',
      {
        name: date,
        exact: true,
      },
    )
    const span = ({ name }: { name: string }) => page.getByRole(
      'radio',
      {
        name,
        exact: true,
      },
    )
    expect(await view({
      page,
      name: 'List',
    }).getAttribute('aria-selected')).toBe('true')
    await view({
      page,
      name: 'Calendar',
    }).click()
    await until({
      what: 'the week with a coming run',
      check: async () => await button({
        within: day({ date: '2027-01-06' }),
        name: /^Daily look/,
      }).count() === 1,
    })
    expect(await page.getByRole(
      'group',
      { name: /^2027-01-0/ },
    ).count()).toBe(7)
    expect(await button({
      within: day({ date: '2027-01-06' }),
      name: /^Often checked/,
    }).count()).toBe(1)
    expect(plain({
      text: await button({
        within: day({ date: '2027-01-06' }),
        name: /^Often checked/,
      }).innerText(),
    })).toContain('Every 6 hours')
    expect(await button({
      within: day({ date: '2027-01-04' }),
      name: /^Daily look.*Started/,
    }).count()).toBe(1)
    expect(await button({
      within: day({ date: '2027-01-05' }),
      name: /^(Daily look|Often checked)/,
    }).count()).toBe(0)
    await span({ name: 'Month' }).click()
    await until({
      what: 'January with its last week',
      check: async () => await button({
        within: day({ date: '2027-01-29' }),
        name: /^Daily look/,
      }).count() === 1,
    })
    expect(await page.getByText(
      'January 2027',
      { exact: true },
    ).isVisible()).toBe(true)
    await button({
      within: page,
      name: 'Later',
    }).click()
    await until({
      what: 'February',
      check: async () => await button({
        within: day({ date: '2027-02-28' }),
        name: /^Daily look/,
      }).count() === 1,
    })
    await button({
      within: page,
      name: 'Today',
    }).click()
    const grid = day({ date: '2027-01-06' })
    const before = await grid.boundingBox()
    await button({
      within: page,
      name: 'Filter',
    }).click()
    await button({
      within: page,
      name: 'Titan: all',
    }).click()
    await option({
      within: page,
      name: nameOf(titan),
    }).click()
    await page.keyboard.press('Escape')
    await until({
      what: 'only the schedules of this Titan',
      check: async () => await button({
        within: page,
        name: /^Often checked/,
      }).count() === 0 && await button({
        within: day({ date: '2027-01-06' }),
        name: /^Daily look/,
      }).count() === 1,
    })
    expect(await grid.boundingBox()).toEqual(before)
    await button({
      within: page,
      name: 'Open Wednesday, Jan 6',
    }).click()
    await until({
      what: 'the day by its hours',
      check: async () => await span({ name: 'Day' }).getAttribute('aria-checked') === 'true' && await page.getByRole(
        'list',
        {
          name: 'Hours',
          exact: true,
        },
      ).getByRole(
        'button',
        { name: /^Daily look/ },
      )
        .count() === 1,
    })
    await button({
      within: page,
      name: /^Daily look/,
    }).click()
    expect(await chipText({
      within: page,
      name: /^Days and time/,
    })).toBe('9:00 AM')
    expect(await chipText({
      within: page,
      name: /^Repeat/,
    })).toBe('Every day')
    await button({
      within: page,
      name: 'Back to Schedules',
    }).click()
    expect(await view({
      page,
      name: 'Calendar',
    }).getAttribute('aria-selected')).toBe('true')
    expect(await span({ name: 'Day' }).getAttribute('aria-checked')).toBe('true')
    expect(await page.getByRole(
      'heading',
      { name: 'tomorrow' },
    ).count()).toBe(1)
    await span({ name: 'Week' }).click()
    await until({
      what: 'the past run in the week',
      check: async () => await button({
        within: day({ date: '2027-01-04' }),
        name: /^Daily look/,
      }).count() === 1,
    })
    await button({
      within: day({ date: '2027-01-04' }),
      name: /^Daily look/,
    }).click()
    await until({
      what: 'the task of the past run',
      check: async () => await page.locator(`[data-task="${made.id}"][data-tab]`).count() > 0,
    })
  },
)

test(
  'blocks that are on come first by their next run, and a one-time schedule that ran waits in History until its time changes',
  async () => {
    computerZone()
    const clock = useFakeClock({
      now: AT,
      dateOnly: true,
    })
    const titan = await app.titan()
    const later = await seed({
      titan,
      title: 'Later message',
      when: {
        kind: 'once',
        at: '2027-01-03T15:00:00.000Z',
      },
    })
    const off = await seed({
      titan,
      title: 'Resting message',
      when: {
        kind: 'interval',
        firstAt: '2027-01-01T13:00:00.000Z',
        hours: 6,
      },
    })
    const sooner = await seed({
      titan,
      title: 'Sooner message',
      when: {
        kind: 'interval',
        firstAt: '2027-01-02T13:00:00.000Z',
        hours: 6,
      },
    })
    await titan.owner({
      args: [
        'schedule',
        '--id',
        off,
        '--enabled',
        'off',
      ],
    })
    const older = await seed({
      titan,
      title: 'Older look back',
      when: {
        kind: 'once',
        at: '2027-01-01T13:00:00.000Z',
      },
    })
    const newer = await seed({
      titan,
      title: 'Newer look back',
      when: {
        kind: 'once',
        at: '2027-01-01T14:00:00.000Z',
      },
    })

    for (const {
      id,
      dueAt,
    } of [
        {
          id: older,
          dueAt: '2027-01-01T13:00:00.000Z',
        },
        {
          id: newer,
          dueAt: '2027-01-01T14:00:00.000Z',
        },
      ]) {
      addRun({
        id,
        dueAt,
      })
    }

    await titan.owner({
      args: [
        'schedule',
        '--id',
        newer,
        '--enabled',
        'off',
      ],
    })
    const missed = await seed({
      titan,
      title: 'Unheard message',
      when: {
        kind: 'once',
        at: '2027-01-01T16:00:00.000Z',
      },
    })
    await titan.owner({
      args: [
        'schedule',
        '--id',
        missed,
        '--enabled',
        'off',
      ],
    })
    const now = '2027-01-01T20:00:00.000Z'
    clock.set({ at: now })
    const page = await openSchedules({
      titan,
      at: now,
    })
    const own: string[] = [
      later,
      off,
      sooner,
      older,
      newer,
      missed,
    ]

    const shown = async () => {
      const ids = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>('article[data-schedule-id]')]
        .map(block => block.dataset.scheduleId!))

      return ids.filter(id => own.includes(id))
    }

    await row({
      page,
      id: sooner,
    }).waitFor()
    expect(await shown()).toEqual([
      sooner,
      later,
      off,
      missed,
    ])
    expect(plain({
      text: await row({
        page,
        id: missed,
      }).innerText(),
    })).toContain('Missed today at 11:00 AM')
    await row({
      page,
      id: missed,
    }).getByRole('switch')
      .click()
    await until({
      what: 'the missed schedule switched on',
      check: () => saved({ id: missed }).schedule?.enabled,
    })
    await until({
      what: 'its missed time still named',
      check: async () => await page.locator('[data-pending]').count() === 0 && plain({
        text: await row({
          page,
          id: missed,
        }).innerText(),
      }).includes('Missed today at 11:00 AM'),
    })
    expect(await shown()).toEqual([
      sooner,
      later,
      missed,
      off,
    ])
    expect(plain({
      text: await row({
        page,
        id: sooner,
      }).innerText(),
    })).toContain('Every 6 hours, next tomorrow at 8:00 AM')
    await row({
      page,
      id: sooner,
    }).getByRole('switch')
      .click()
    await until({
      what: 'the switched-off block below the one still on',
      check: async () => (await shown())[0] === later,
    })
    await view({
      page,
      name: 'History',
    }).click()
    await until({
      what: 'what ran, newest first',
      check: async () => (await shown()).join() === [
        newer,
        older,
      ].join(),
    })
    const spent = row({
      page,
      id: newer,
    }).getByRole('switch')
    expect(await spent.getAttribute('aria-checked')).toBe('false')
    await spent.hover()
    await page.getByRole('tooltip').filter({ hasText: 'set to run only once' })
      .waitFor()
    await spent.click({ force: true })
    await button({
      within: page,
      name: 'Newer look back',
    }).click()
    await button({
      within: page,
      name: /^Repeat/,
    }).click()
    await option({
      within: page,
      name: 'Every chosen day',
    }).click()
    await page.keyboard.press('Escape')
    await until({
      what: 'the schedule running again every day',
      check: () => saved({ id: newer }).schedule?.enabled
        && saved({ id: newer }).schedule?.when.kind === 'daily',
    })
    await button({
      within: page,
      name: 'Back to Schedules',
    }).click()
    await until({
      what: 'the schedule back in the list',
      check: async () => await view({
        page,
        name: 'List',
      }).getAttribute('aria-selected') === 'true' && (await shown()).includes(newer),
    })
  },
)

test(
  'on a phone a press says why a schedule that ran stays off, and why no more than 23 hours can be chosen',
  async () => {
    computerZone()
    const clock = useFakeClock({
      now: AT,
      dateOnly: true,
    })
    const titan = await app.titan()
    const id = await seed({
      titan,
      title: 'Past message',
      when: {
        kind: 'once',
        at: '2027-01-01T13:00:00.000Z',
      },
    })
    addRun({
      id,
      dueAt: '2027-01-01T13:00:00.000Z',
    })
    const now = '2027-01-01T14:00:00.000Z'
    clock.set({ at: now })
    const page = await openSchedules({
      titan,
      at: now,
      viewport: {
        width: 390,
        height: 844,
      },
      touch: true,
    })
    await view({
      page,
      name: 'History',
    }).tap()
    await row({
      page,
      id,
    }).getByRole('switch')
      .tap({ force: true })
    const words = page.getByRole('tooltip')
    await words.filter({ hasText: 'open it and change when it runs' }).waitFor()
    await nextFrames({
      page,
      count: FRAMES_PAST_A_LEFT_TOOLTIP,
    })
    expect(await words.count()).toBe(1)
    await view({
      page,
      name: 'History',
    }).tap()
    await until({
      what: 'the words gone after a press elsewhere',
      check: async () => await words.count() === 0,
    })
    await button({
      within: page,
      name: 'Past message',
    }).tap()
    await button({
      within: page,
      name: /^Repeat/,
    }).tap()
    await button({
      within: page,
      name: 'More than 23 hours',
    }).tap()
    await words.filter({ hasText: 'use “Every chosen day”' }).waitFor()
    expect(await chipText({
      within: page,
      name: /^Repeat/,
    })).toBe('Once')
    await field({
      within: page,
      name: HOURS_FIELD,
    }).fill('5')
    await page.keyboard.press('Enter')
    await until({
      what: 'the panel closed with its hours',
      check: async () => await chipText({
        within: page,
        name: /^Repeat/,
      }) === 'Every 5 hours' && await page.locator('.popover-panel').count() === 0,
    })
    await nextFrames({
      page,
      count: 2,
    })
    expect(await words.count()).toBe(0)
  },
)

test(
  'several projects are found by search, stand beside the tabs as far as they fit and are cleared together',
  async () => {
    const titan = await app.titan()
    const names = [
      'filter-amalthea',
      'filter-callirrhoe',
      'filter-erinome',
      'filter-euporie',
      'filter-hermippe',
      'filter-megaclite',
      'filter-taygete',
    ]
    const ids: string[] = []

    for (const name of names) {
      const project = titan.folder({ name })
      await titan.owner({
        args: [
          'project',
          'add',
          project,
        ],
      })
      ids.push(await seed({
        titan,
        title: `Look at ${name}`,
        action: {
          kind: 'worker',
          instructions: 'Read it all',
          project,
          level: 'medium',
        },
      }))
    }

    const choose = async ({ page }: { page: Page }) => {
      await button({
        within: page,
        name: 'Filter',
      }).click()
      await button({
        within: page,
        name: 'Project: all',
      }).click()

      for (const name of names.slice(1)) {
        await page.getByRole(
          'combobox',
          {
            name: 'Search projects',
            exact: true,
          },
        ).fill(name.slice(
          0,
          -1,
        ))
        await option({
          within: page,
          name,
        }).click()
      }

      await page.keyboard.press('Escape')
      await page.keyboard.press('Escape')
      await until({
        what: 'only the schedules of the chosen projects',
        check: async () => await row({
          page,
          id: ids[0]!,
        }).count() === 0 && await row({
          page,
          id: ids[1]!,
        }).count() === 1,
      })
    }

    const page = await openSchedules({ titan })
    const search = page.getByRole(
      'combobox',
      {
        name: 'Search schedules',
        exact: true,
      },
    )
    const before = await search.boundingBox()
    await choose({ page })
    expect(await search.boundingBox()).toEqual(before)
    const active = page.getByRole(
      'group',
      { name: 'Active filters' },
    )
    const more = button({
      within: active,
      name: /more filters$/,
    })
    const crosses = await active.locator('span:not([inert]) > button').count()
    expect(await more.innerText()).toBe(`+${names.length - 1 - crosses}`)
    expect(crosses).toBeGreaterThan(0)
    await more.click()
    await button({
      within: page.locator('.popover-panel'),
      name: 'Remove the filter filter-taygete',
    }).click()
    await page.keyboard.press('Escape')
    expect(await dialog({ page }).isVisible()).toBe(true)
    expect(await page.getByRole('tooltip').count()).toBe(0)
    await until({
      what: 'the schedule of the removed project gone',
      check: async () => await row({
        page,
        id: ids.at(-1)!,
      }).count() === 0,
    })
    await button({
      within: active,
      name: 'Clear all',
    }).click()
    await row({
      page,
      id: ids[0]!,
    }).waitFor()
    expect(await active.count()).toBe(0)

    const phone = await openSchedules({
      titan,
      viewport: {
        width: 390,
        height: 844,
      },
      touch: true,
    })
    await choose({ page: phone })
    const filter = button({
      within: phone,
      name: 'Filter, 6 active',
    })
    expect(plain({ text: await filter.innerText() })).toBe('Filter 6')
    await filter.click()
    await button({
      within: phone.locator('.popover-panel'),
      name: 'Clear all',
    }).click()
    await row({
      page: phone,
      id: ids[0]!,
    }).waitFor()
  },
)

test(
  'a run says what came of it: the state and last report of its task, the reason it failed, or who got the message',
  async () => {
    const titan = await app.titan()
    const other = await app.titan()
    const id = await seed({
      titan,
      title: 'Weekly look',
      action: {
        kind: 'worker',
        instructions: 'Read it all',
        level: 'medium',
      },
    })
    const message = await seed({
      titan: other,
      title: 'Ask about the papers',
    })
    await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--key',
        'weekly-look',
        '--title',
        'Weekly look',
        '--brief',
        'Synthetic task.',
      ],
    })
    const made = await workerLine({
      titan,
      key: 'weekly-look',
      line: 'done: Three pull requests wait for you.',
    })
    await titan.owner({
      args: [
        'outcome',
        'weekly-look',
        'done',
      ],
    })
    addRun({
      id,
      status: 'started',
      taskId: made.id,
    })
    addRun({
      id,
      index: 1,
      status: 'failed',
      taskId: made.id,
      detail: 'No account was free.',
    })
    addRun({ id: message })
    const page = await openSchedules({ titan })
    await row({
      page,
      id,
    }).getByText(
      'Last run failed',
      { exact: true },
    )
      .waitFor()
    await button({
      within: dialog({ page }),
      name: 'Weekly look',
    }).click()
    const runs = page.getByRole(
      'region',
      {
        name: 'Last runs',
        exact: true,
      },
    )
    await until({
      what: 'the task of the first run with its last report',
      check: async () => plain({
        text: await run({
          page,
          text: 'Three pull requests wait for you.',
        }).innerText(),
      }).includes('Done'),
    })
    expect(plain({
      text: await run({
        page,
        text: 'No account was free.',
      }).innerText(),
    })).toContain('Failed')
    expect(await runs.getByRole('button').count()).toBe(1)
    await button({
      within: page,
      name: 'Back to Schedules',
    }).click()
    await button({
      within: page,
      name: 'Ask about the papers',
    }).click()
    await run({
      page,
      text: `${nameOf(other)} got the message`,
    }).click()
    await until({
      what: 'the chat of the Titan that got it',
      check: async () => page.url().includes(`/titan/${other.id}/`)
        && await dialog({ page }).count() === 0,
    })
  },
)

test(
  'the chat opened from a schedule is not left behind a focused card',
  async () => {
    const titan = await app.titan()
    await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--title',
        'Sort the shelf',
      ],
    })
    addRun({
      id: await seed({
        titan,
        title: 'Ask about the papers',
      }),
    })
    const page = await openTitan({
      port: app.port(),
      titanId: titan.id,
      reducedMotion: true,
    })
    const card = page.locator('[data-floating-card]')
    await focusFromPill({
      page,
      card: page.locator('[data-column] .card'),
    })
    await expect.poll(() => card.evaluate(element => element.matches(':modal'))).toBe(true)
    await page.keyboard.press('Alt+KeyK')
    await button({
      within: page,
      name: 'Ask about the papers',
    }).click()
    await run({
      page,
      text: `${nameOf(titan)} got the message`,
    }).click()
    await expect.poll(() => card.evaluate(element => element.matches(':modal'))).toBe(false)
    expect(await card.isVisible()).toBe(true)
  },
)

const CALENDAR_NOW = '2027-01-05T15:00:00.000Z'

async function openCalendar({
  titan,
  ...options
}: Omit<Parameters<typeof openSchedules>[0], 'at'>) {
  computerZone()
  useFakeClock({
    now: CALENDAR_NOW,
    dateOnly: true,
  })
  const page = await openSchedules({
    titan,
    at: CALENDAR_NOW,
    ...options,
  })
  await view({
    page,
    name: 'Calendar',
  }).click()
  const day = ({ date }: { date: string }) => page.getByRole(
    'group',
    {
      name: date,
      exact: true,
    },
  )
  const span = ({ name }: { name: string }) => page.getByRole(
    'radio',
    {
      name,
      exact: true,
    },
  )
  await day({ date: '2027-01-09' }).waitFor()

  return {
    page,
    day,
    span,
    hours: page.getByRole(
      'list',
      {
        name: 'Hours',
        exact: true,
      },
    ),
    form: dialog({
      page,
      name: 'New schedule',
    }),
    startsAt: () => chipText({
      within: page,
      name: /^Date and time/,
    }),
    back: () => button({
      within: page,
      name: 'Back to Schedules',
    }).click(),
  }
}

test(
  'with a mouse an empty spot of the calendar starts a new schedule at its day and time, which then stands there lit up',
  async () => {
    const titan = await app.titan()
    const {
      page,
      day,
      span,
      hours,
      form,
      startsAt,
      back,
    } = await openCalendar({
      titan,
      reducedMotion: false,
      beforeLoad: async ({ page }) => {
        await page.addInitScript(() => {
          document.addEventListener(
            'animationstart',
            ({
              animationName,
              target,
            }) => {
              if (animationName === 'lit-up') {
                document.documentElement.dataset.litUp = (target as HTMLElement).getAttribute('aria-label')!
              }
            },
          )
        })
      },
    })
    const friday = day({ date: '2027-01-08' })
    const spot = button({
      within: friday,
      name: 'New schedule, Friday, Jan 8 at 9:00 AM',
    })
    const opacity = () => spot.evaluate(element => getComputedStyle(element).opacity)
    expect(await opacity()).toBe('0')
    await friday.hover()
    expect(await opacity()).toBe('1')
    await button({
      within: friday,
      name: 'Open Friday, Jan 8',
    }).hover()
    expect(await opacity()).toBe('0')
    await friday.click()
    await form.waitFor()
    expect(await startsAt()).toBe('Friday 9:00 AM')
    await button({
      within: form,
      name: /^Repeat/,
    }).click()
    await option({
      within: form,
      name: 'Every chosen day',
    }).click()
    expect(await form.getByRole(
      'listbox',
      { name: 'Days' },
    ).getByRole(
      'option',
      { selected: true },
    )
      .allInnerTexts()).toEqual(['Friday'])
    await page.keyboard.press('Escape')
    await button({
      within: form,
      name: /^Repeat/,
    }).click()
    await option({
      within: form,
      name: 'Once',
    }).click()
    await button({
      within: form,
      name: /^Date and time/,
    }).click()
    await button({
      within: form,
      name: '2027-01-20',
    }).click()
    await page.keyboard.press('Escape')
    await button({
      within: form,
      name: /^Repeat/,
    }).click()
    await option({
      within: form,
      name: 'Every chosen day',
    }).click()
    expect(await form.getByRole(
      'listbox',
      { name: 'Days' },
    ).getByRole(
      'option',
      { selected: true },
    )
      .allInnerTexts()).toEqual(['Wednesday'])
    await page.keyboard.press('Escape')
    await back()
    expect(await span({ name: 'Week' }).getAttribute('aria-checked')).toBe('true')
    await day({ date: '2027-01-05' }).click()
    expect(await startsAt()).toBe('today 11:00 AM')
    await back()
    await day({ date: '2027-01-04' }).click()
    await until({
      what: 'a past day opened by its hours',
      check: async () => await span({ name: 'Day' }).getAttribute('aria-checked') === 'true',
    })
    expect(await page.getByRole(
      'button',
      { name: /^New schedule, / },
    ).count()).toBe(0)
    await hours.getByRole('listitem').nth(15)
      .click()
    expect(await form.count()).toBe(0)
    await span({ name: 'Month' }).click()
    await button({
      within: page,
      name: 'Open Friday, Jan 22',
    }).click()
    await button({
      within: page,
      name: 'New schedule, Friday, Jan 22 at 3:00 PM',
    }).focus()
    await page.keyboard.press('Enter')
    await form.waitFor()
    expect(await startsAt()).toBe('Jan 22 3:00 PM')
    await back()
    await span({ name: 'Month' }).click()
    await button({
      within: page,
      name: 'New schedule, Wednesday, Jan 20 at 9:00 AM',
    }).focus()
    await page.keyboard.press('Enter')
    await field({
      within: form,
      name: /^Message /,
    }).fill('Water the ferns')
    await button({
      within: form,
      name: 'Create',
    }).click()
    await button({
      within: day({ date: '2027-01-20' }),
      name: /^Water the ferns/,
    }).waitFor()
    expect(titled({ title: 'Water the ferns' })?.when).toEqual({
      kind: 'once',
      at: '2027-01-20T14:00:00.000Z',
    })
    await until({
      what: 'the day of the new schedule lighting up',
      check: () => page.evaluate(() => document.documentElement.dataset.litUp === '2027-01-20'),
    })
    await page.evaluate(() => {
      delete document.documentElement.dataset.litUp
    })
    await button({
      within: day({ date: '2027-01-20' }),
      name: /^Water the ferns/,
    }).click()
    await back()
    await day({ date: '2027-01-20' }).waitFor()
    await nextFrames({
      page,
      count: 2,
    })
    expect(await page.evaluate(() => document.documentElement.dataset.litUp)).toBeUndefined()
  },
)

test(
  'on a phone a spot offers a new schedule or the day, repeated keyboard and pointer presses close it, and pressing elsewhere closes it',
  async () => {
    const titan = await app.titan()
    const {
      page,
      day,
      span,
      hours,
      form,
      startsAt,
      back,
    } = await openCalendar({
      titan,
      viewport: {
        width: 390,
        height: 844,
      },
      touch: true,
    })
    const menu = page.getByRole('menu')
    const choice = ({ name }: { name: string | RegExp }) => menu.getByRole(
      'menuitem',
      { name },
    )
    expect(await button({
      within: day({ date: '2027-01-04' }),
      name: /^New schedule/,
    }).count()).toBe(0)
    const newSchedule = button({
      within: day({ date: '2027-01-07' }),
      name: 'New schedule, Thursday, Jan 7 at 9:00 AM',
    })
    await newSchedule.focus()
    await newSchedule.press('Enter')
    await menu.waitFor()
    await newSchedule.focus()
    await newSchedule.press('Enter')
    await menu.waitFor({ state: 'hidden' })
    await newSchedule.tap()
    await choice({ name: /^New schedule/ }).tap()
    await form.waitFor()
    expect(await startsAt()).toBe('Thursday 9:00 AM')
    await back()
    await span({ name: 'Month' }).tap()
    const cell = day({ date: '2027-01-13' })
    const monthSpot = button({
      within: cell,
      name: /^New schedule,/,
    })
    await monthSpot.focus()
    await monthSpot.press('Enter')
    await menu.waitFor()
    const originalPlace = await menu.boundingBox()
    expect(originalPlace).not.toBeNull()
    const otherSpot = button({
      within: day({ date: '2027-01-15' }),
      name: /^New schedule,/,
    })
    await otherSpot.focus()
    await otherSpot.press('Enter')
    await page.getByRole(
      'menu',
      {
        name: 'Friday, Jan 15',
        exact: true,
      },
    ).waitFor()
    await until({
      what: 'the menu to follow the newly selected calendar spot',
      check: async () => {
        const moved = await menu.boundingBox()

        return moved !== null && originalPlace !== null
          && (Math.abs(moved.x - originalPlace.x) > 1 || Math.abs(moved.y - originalPlace.y) > 1)
      },
    })
    await otherSpot.focus()
    await otherSpot.press('Enter')
    await menu.waitFor({ state: 'hidden' })
    const place = {
      position: {
        x: 10,
        y: 60,
      },
    }
    await cell.tap(place)
    await menu.waitFor()
    await cell.tap({
      position: {
        x: 10,
        y: 40,
      },
    })
    await until({
      what: 'the menu closed by a second press',
      check: async () => await menu.count() === 0,
    })
    await cell.tap(place)
    await choice({ name: 'Open day' }).tap()
    await until({
      what: 'the day by its hours',
      check: async () => await span({ name: 'Day' }).getAttribute('aria-checked') === 'true',
    })
    await hours.getByRole('listitem').nth(12)
      .tap({
        position: {
          x: 10,
          y: 10,
        },
      })
    await menu.waitFor()
    expect(await choice({ name: 'Open day' }).count()).toBe(0)
    await choice({ name: /12:00\sPM$/ }).tap()
    await form.waitFor()
    expect(await startsAt()).toBe('Jan 13 12:00 PM')
  },
)

test(
  'every N days can be created and edited with its date and time at phone and desktop widths',
  async () => {
    computerZone()
    useFakeClock({
      now: AT,
      dateOnly: true,
    })
    const titan = await app.titan()

    for (const width of [
      390,
      1440,
    ]) {
      const page = await openSchedules({
        titan,
        at: AT,
        viewport: {
          width,
          height: 900,
        },
      })
      await button({
        within: page,
        name: 'New',
      }).click()
      const form = dialog({
        page,
        name: 'New schedule',
      })
      await field({
        within: form,
        name: /^Message /,
      }).fill(`Review every few days ${width}`)
      await button({
        within: form,
        name: /^Date and time/,
      }).click()
      await button({
        within: form,
        name: '2027-01-04',
      }).click()
      await page.keyboard.press('Escape')
      await button({
        within: form,
        name: /^Repeat/,
      }).click()
      await field({
        within: form,
        name: 'Days between runs',
      }).fill('3')
      await page.keyboard.press('Enter')
      expect(await chipText({
        within: form,
        name: /^Repeat/,
      })).toBe('Every 3 days')
      await button({
        within: form,
        name: /^First run/,
      }).click()
      expect(await button({
        within: form,
        name: '2027-01-04',
      }).getAttribute('aria-pressed')).toBe('true')
      await option({
        within: form,
        name: /^9:00\sAM$/,
      }).click()
      await button({
        within: form,
        name: 'Create',
      }).click()
      await until({
        what: 'the day interval saved',
        check: () => titled({ title: `Review every few days ${width}` })?.when.kind === 'every-days',
      })
      const schedule = titled({ title: `Review every few days ${width}` })!
      expect(schedule.when).toEqual({
        kind: 'every-days',
        days: 3,
        firstDate: '2027-01-04',
        time: '09:00',
      })
      await button({
        within: page,
        name: schedule.title,
      }).click()
      await button({
        within: page,
        name: /^Repeat/,
      }).click()
      expect(await field({
        within: page,
        name: 'Days between runs',
      }).inputValue()).toBe('3')
      await field({
        within: page,
        name: 'Days between runs',
      }).fill('10')
      await page.keyboard.press('Enter')
      await until({
        what: 'the edited day interval saved',
        check: () => {
          const when = saved({ id: schedule.id }).schedule?.when

          return when?.kind === 'every-days' && when.days === 10
        },
      })
      await page.close()
    }
  },
)
