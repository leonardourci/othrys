// Runs for: apps/web/src/schedules, apps/web/src/shared/ui/date-time.tsx, apps/web/src/shared/shortcuts.ts, apps/web/src/app, apps/server/schedules, apps/server/cli/commands/schedule.ts, apps/server/connection, apps/server/app/server.ts, apps/server/app/server-daemon.ts
import { randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { beforeAll, expect, onTestFinished, test, vi } from 'vitest'
import { startOthrys, until, type Othrys, type Titan } from '../setup/othrys.ts'
import { openTitan } from '../setup/browser/page.ts'
import { useFakeClock } from '../setup/clock.ts'
import { recordSchedule } from '#schedules/files.ts'
import { readSchedules } from '#schedules/read.ts'
import type { ScheduleView } from '#schedules/schedules.service.ts'

const AT = '2027-01-01T12:00:00.000Z'
const ZONE = 'America/New_York'
let app: Othrys

beforeAll(async () => {
  app = await startOthrys()
})

async function seed({
  titan,
  title = 'Review the guide',
}: {
  titan: Titan
  title?: string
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
        action: {
          kind: 'reminder',
          text: 'Read the updated guide.',
        },
        when: {
          kind: 'daily',
          firstDate: '2050-01-01',
          time: '09:00',
        },
      }),
    ],
  })

  return id
}

test(
  'one window creates both kinds, edits in place, shows live runs and links, switches off, deletes with confirmation and consumes entry links',
  async () => {
    onTestFinished(() => vi.unstubAllEnvs())
    vi.stubEnv(
      'TZ',
      ZONE,
    )
    useFakeClock({
      now: AT,
      dateOnly: true,
    })
    const titan = await app.titan()
    const id = await seed({ titan })
    const page = await openTitan({
      port: app.port(),
      titanId: titan.id,
      timezone: 'Asia/Tokyo',
      reducedMotion: true,
      beforeLoad: async ({ page }) => {
        await page.clock.setFixedTime(new Date(AT))
      },
    })
    await page.getByRole(
      'button',
      {
        name: 'Schedules',
        exact: true,
      },
    ).click()
    const window = page.getByRole(
      'dialog',
      {
        name: 'Schedules',
        exact: true,
      },
    )
    await until({
      what: 'the saved entry to arrive',
      check: async () => await window.getByText(
        'Review the guide',
        { exact: true },
      ).isVisible(),
    })
    expect(await window.getByText(
      ZONE,
      { exact: true },
    ).count()).toBeGreaterThan(0)
    const listFrame = await window.boundingBox()
    await window.getByRole(
      'button',
      {
        name: 'New',
        exact: true,
      },
    ).click()
    const form = page.getByRole(
      'dialog',
      {
        name: 'New schedule',
        exact: true,
      },
    )
    expect((await form.boundingBox())?.height).toBe(listFrame?.height)
    await form.getByRole(
      'textbox',
      {
        name: 'Schedule title',
        exact: true,
      },
    ).fill('Check links')
    await form.getByRole(
      'radio',
      {
        name: 'Start a worker',
        exact: true,
      },
    ).click()
    await form.getByRole(
      'combobox',
      {
        name: 'Repeat',
        exact: true,
      },
    ).click()
    await page.getByRole(
      'option',
      {
        name: 'Every X hours',
        exact: true,
      },
    ).click()
    await form.getByRole(
      'textbox',
      {
        name: 'Interval hours',
        exact: true,
      },
    ).fill('4')
    await form.getByRole(
      'textbox',
      {
        name: `Time in ${ZONE}`,
        exact: true,
      },
    ).fill('09:00')
    await form.getByRole(
      'textbox',
      {
        name: 'Instructions',
        exact: true,
      },
    ).fill('Check the local links and report the result.')
    await until({
      what: 'the next occurrence preview',
      check: async () => await form.getByRole(
        'button',
        {
          name: 'Add',
          exact: true,
        },
      ).isEnabled(),
    })
    await form.getByRole(
      'button',
      {
        name: 'Add',
        exact: true,
      },
    ).click()
    const saved = await until({
      what: 'the worker schedule on disk',
      check: async () => {
        const receipt = await titan.owner({ args: ['schedule'] })

        return (receipt.schedules as ScheduleView[]).find(row => row.schedule?.title === 'Check links')
      },
    })
    expect(saved.schedule?.when).toEqual({
      kind: 'interval',
      firstAt: '2027-01-01T14:00:00.000Z',
      hours: 4,
    })
    expect(saved.schedule?.action).toEqual({
      kind: 'worker',
      instructions: 'Check the local links and report the result.',
    })
    const editor = page.getByRole(
      'dialog',
      {
        name: 'Check links',
        exact: true,
      },
    )
    await editor.getByRole(
      'textbox',
      {
        name: 'Schedule title',
        exact: true,
      },
    ).fill('Check project links')
    await editor.getByRole(
      'textbox',
      {
        name: 'Schedule title',
        exact: true,
      },
    ).press('Enter')
    await until({
      what: 'the title edit to be durable',
      check: () => readSchedules().find(row => row.id === saved.id)?.schedule?.title === 'Check project links',
    })
    await editor.getByRole(
      'button',
      {
        name: 'All schedules',
        exact: true,
      },
    ).click()
    await window.getByRole(
      'button',
      {
        name: 'Actions for Check project links',
        exact: true,
      },
    ).click()
    await page.getByRole(
      'menuitem',
      {
        name: 'Turn off',
        exact: true,
      },
    ).click()
    await until({
      what: 'the switch to be durable',
      check: () => readSchedules().find(row => row.id === saved.id)?.schedule?.enabled === false,
    })
    await window.getByRole(
      'button',
      {
        name: 'Actions for Check project links',
        exact: true,
      },
    ).click()
    await page.getByRole(
      'menuitem',
      {
        name: 'Delete',
        exact: true,
      },
    ).click()
    await page.getByRole(
      'dialog',
      {
        name: 'Delete Check project links?',
        exact: true,
      },
    ).getByRole(
      'button',
      {
        name: 'Keep',
        exact: true,
      },
    )
      .click()
    expect(readSchedules().some(row => row.id === saved.id)).toBe(true)
    await window.getByRole(
      'button',
      {
        name: 'Actions for Check project links',
        exact: true,
      },
    ).click()
    await page.getByRole(
      'menuitem',
      {
        name: 'Delete',
        exact: true,
      },
    ).click()
    await page.getByRole(
      'dialog',
      {
        name: 'Delete Check project links?',
        exact: true,
      },
    ).getByRole(
      'button',
      {
        name: 'Delete',
        exact: true,
      },
    )
      .click()
    await until({
      what: 'the confirmed delete',
      check: () => !readSchedules().some(row => row.id === saved.id),
    })
    recordSchedule({
      id,
      actor: 'test',
      change: {
        t: 'schedule.run',
        run: {
          id: randomUUID(),
          scheduleId: id,
          dueAt: AT,
          recordedAt: AT,
          late: true,
          status: 'skipped',
          detail: 'Previous run needs you',
        },
      },
    })
    await until({
      what: 'a run arriving without refreshing the page',
      check: async () => await window.getByText(
        'Previous run needs you',
        { exact: true },
      ).count() > 0,
    })
    await page.goto(`http://127.0.0.1:${app.port()}/titan/${titan.id}/?schedule=${id}`)
    await until({
      what: 'a direct entry link opening',
      check: async () => await page.getByRole(
        'dialog',
        {
          name: 'Review the guide',
          exact: true,
        },
      ).isVisible(),
    })
    expect(new URL(page.url()).searchParams.has('schedule')).toBe(false)
    await page.goto(`http://127.0.0.1:${app.port()}/titan/${titan.id}/?schedule=${randomUUID()}`)
    await until({
      what: 'a missing entry returning to the list',
      check: async () => await page.getByText(
        'This schedule is no longer available.',
        { exact: true },
      ).isVisible(),
    })
    expect(new URL(page.url()).searchParams.has('schedule')).toBe(false)
    vi.unstubAllEnvs()
  },
)

test(
  'list and New fit the same frame on a phone and desktop in both themes',
  async () => {
    const titan = await app.titan()
    await seed({ titan })
    const output = process.env.OTHRYS_SCHEDULE_PICTURES

    if (output) {
      mkdirSync(
        output,
        { recursive: true },
      )
    }

    for (const width of [
      390,
      1440,
    ]) {
      for (const theme of [
        'light',
        'dark',
      ] as const) {
        const page = await openTitan({
          port: app.port(),
          titanId: titan.id,
          viewport: {
            width,
            height: 900,
          },
          touch: width === 390,
          reducedMotion: true,
        })
        await page.emulateMedia({ colorScheme: theme })

        if (output) {
          await page.screenshot({
            path: join(
              output,
              `before-${width}-${theme}.png`,
            ),
          })
        }

        await page.getByRole(
          'button',
          {
            name: 'Schedules',
            exact: true,
          },
        ).click()
        const list = page.getByRole(
          'dialog',
          {
            name: 'Schedules',
            exact: true,
          },
        )
        await until({
          what: 'the list before its picture',
          check: async () => await list.getByText(
            'Review the guide',
            { exact: true },
          ).isVisible(),
        })
        const frame = await list.boundingBox()
        expect(frame!.width).toBeLessThanOrEqual(width)
        expect(frame!.x).toBeGreaterThanOrEqual(0)
        expect(frame!.y + frame!.height).toBeLessThanOrEqual(900)

        if (output) {
          await page.screenshot({
            path: join(
              output,
              `list-${width}-${theme}.png`,
            ),
          })
        }

        await list.getByRole(
          'button',
          {
            name: 'New',
            exact: true,
          },
        ).click()
        const form = page.getByRole(
          'dialog',
          {
            name: 'New schedule',
            exact: true,
          },
        )
        const nextFrame = await form.boundingBox()
        expect(nextFrame?.height).toBe(frame?.height)
        expect(nextFrame?.width).toBe(frame?.width)
        const fits = await form.evaluate(element => element.scrollWidth <= element.clientWidth)
        expect(fits).toBe(true)
        await form.getByRole(
          'radio',
          {
            name: 'Start a worker',
            exact: true,
          },
        ).click()

        if (output) {
          await page.screenshot({
            path: join(
              output,
              `new-${width}-${theme}.png`,
            ),
          })
        }

        await page.context().close()
      }
    }
  },
)
