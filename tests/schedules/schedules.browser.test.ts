// Runs for: apps/web/src/schedules, apps/web/src/shared/ui/date-time.tsx, apps/web/src/shared/time.ts, apps/web/src/hypnos, apps/web/src/shared/shortcuts.ts, apps/web/src/app, apps/web/src/connection/connection-requests.ts, apps/web/src/connection/connection-store.ts, apps/web/src/titan/titan-bar.tsx, apps/web/src/tasks/task-reference.tsx, apps/server/schedules, apps/server/cli/commands/schedule.ts, apps/server/connection, apps/server/app/server.ts, apps/server/app/server-daemon.ts
import { randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { beforeAll, expect, onTestFinished, test, vi } from 'vitest'
import { startOthrys, until, type Othrys, type Titan } from '../setup/othrys.ts'
import { holdSends, nextFrames, openTitan } from '../setup/browser/page.ts'
import { useFakeClock } from '../setup/clock.ts'
import { deleteSchedule, recordSchedule } from '#schedules/files.ts'
import { readSchedules } from '#schedules/read.ts'
import type { Schedule } from '#schedules/model.ts'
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
  when = {
    kind: 'daily',
    firstDate: '2050-01-01',
    time: '09:00',
  },
  worker = false,
}: {
  titan: Titan
  title?: string
  when?: Schedule['when']
  worker?: boolean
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
        action: worker ? {
          kind: 'worker',
          instructions: 'Review the guide.',
        } : {
          kind: 'reminder',
          text: title,
        },
        when,
      }),
    ],
  })

  return id
}

test(
  'one window creates both kinds, edits in place, shows live runs and links, switches off, deletes with confirmation and consumes entry links',
  async () => {
    onTestFinished(() => {
      vi.unstubAllEnvs()
    })
    vi.stubEnv(
      'TZ',
      ZONE,
    )
    const clock = useFakeClock({
      now: AT,
      dateOnly: true,
    })
    const titan = await app.titan()
    const id = await seed({ titan })
    const project = titan.folder({ name: 'Atlas' })
    await titan.owner({
      args: [
        'project',
        'add',
        project,
      ],
    })
    let loseNextSave = false
    let networkDown = false
    const page = await openTitan({
      port: app.port(),
      titanId: titan.id,
      timezone: 'Asia/Tokyo',
      reducedMotion: true,
      beforeLoad: async ({ page }) => {
        await page.clock.setFixedTime(new Date(AT))
        await page.routeWebSocket(
          /\/ws(\?|$)/,
          socket => {
            if (networkDown) {
              void socket.close()

              return
            }

            const server = socket.connectToServer()
            let lostReceipt: string | undefined
            socket.onMessage(message => {
              const sent = JSON.parse(String(message))

              if (loseNextSave && sent.name === 'schedule' && sent.args?.includes('--save')) {
                lostReceipt = sent.id
                loseNextSave = false
              }

              server.send(message)
            })
            server.onMessage(message => {
              const received = JSON.parse(String(message))

              if (lostReceipt && received.id === lostReceipt && received.type === 'receipt') {
                networkDown = true
                void socket.close()

                return
              }

              socket.send(message)
            })
          },
        )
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
      `Times in ${ZONE}`,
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
      'radio',
      {
        name: 'Start a worker',
        exact: true,
      },
    ).click()
    await form.getByRole(
      'textbox',
      {
        name: 'Schedule title',
        exact: true,
      },
    ).fill('Check links')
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
      'button',
      {
        name: `Date in ${ZONE}`,
        exact: true,
      },
    ).click()
    await page.getByRole(
      'button',
      {
        name: '2027-01-02',
        exact: true,
      },
    ).click()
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
      firstAt: '2027-01-02T14:00:00.000Z',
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
      'combobox',
      {
        name: 'Project',
        exact: true,
      },
    ).click()
    await page.getByRole(
      'option',
      {
        name: 'Atlas',
        exact: true,
      },
    ).click()
    await editor.getByRole(
      'combobox',
      {
        name: 'Agent',
        exact: true,
      },
    ).click()
    await page.getByRole(
      'option',
      {
        name: 'Hard',
        exact: true,
      },
    ).click()
    await until({
      what: 'the worker project and level saved',
      check: () => {
        const action = readSchedules().find(row => row.id === saved.id)?.schedule?.action

        return action?.kind === 'worker' && action.project === project && action.level === 'hard'
      },
    })
    const titleNode = await editor.getByRole(
      'textbox',
      {
        name: 'Schedule title',
        exact: true,
      },
    ).elementHandle()
    const release = await holdSends({ page })
    loseNextSave = true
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
    expect(readSchedules().find(row => row.id === saved.id)?.schedule?.title).toBe('Check links')
    await release()
    await until({
      what: 'the title edit to be durable',
      check: () => readSchedules().find(row => row.id === saved.id)?.schedule?.title === 'Check project links',
    })
    await until({
      what: 'confirmation lost after the durable save',
      check: () => networkDown,
    })
    expect(await titleNode!.evaluate(node => node.isConnected)).toBe(true)
    networkDown = false
    await page.evaluate(() => globalThis.dispatchEvent(new Event('online')))
    await until({
      what: 'the same edit reconciled after reconnect',
      check: async () => await page.locator('[data-titan-workspace][data-connected=true]').count() > 0,
    })
    expect(await titleNode!.evaluate(node => node.isConnected)).toBe(true)
    expect(readSchedules().filter(row => row.id === saved.id)).toHaveLength(1)
    await page.getByRole(
      'dialog',
      {
        name: 'Check project links',
        exact: true,
      },
    ).getByRole(
      'button',
      {
        name: 'Back to Schedules',
        exact: true,
      },
    )
      .click()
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
    await window.getByRole(
      'button',
      {
        name: 'New',
        exact: true,
      },
    ).click()
    const reminder = page.getByRole(
      'dialog',
      {
        name: 'New schedule',
        exact: true,
      },
    )
    await reminder.getByRole(
      'textbox',
      {
        name: 'Message to the Titan',
        exact: true,
      },
    ).fill('Review the result')
    expect(await reminder.getByRole('textbox').count()).toBe(2)
    await reminder.getByRole(
      'textbox',
      {
        name: `Time in ${ZONE}`,
        exact: true,
      },
    ).fill('07:01')
    await until({
      what: 'the reminder preview',
      check: async () => await reminder.getByRole(
        'button',
        {
          name: 'Add',
          exact: true,
        },
      ).isEnabled(),
    })
    clock.set({ at: '2027-01-01T12:02:00.000Z' })
    await reminder.getByRole(
      'button',
      {
        name: 'Add',
        exact: true,
      },
    ).click()
    await until({
      what: 'a refused creation retaining its draft',
      check: async () => await page.getByRole('alert').filter({ hasText: 'future date and time' })
        .count() === 1 && await reminder.getByRole(
        'button',
        {
          name: 'Add',
          exact: true,
        },
      ).isVisible(),
    })
    expect(await page.getByRole('alert').filter({ hasText: 'future date and time' })
      .count()).toBe(1)
    expect(await reminder.getByRole(
      'textbox',
      {
        name: 'Message to the Titan',
        exact: true,
      },
    ).textContent()).toBe('Review the result')
    expect(readSchedules().some(row => row.schedule?.title === 'Review the result')).toBe(false)
    await reminder.getByRole(
      'combobox',
      {
        name: 'Repeat',
        exact: true,
      },
    ).click()
    await page.getByRole(
      'option',
      {
        name: 'Daily',
        exact: true,
      },
    ).click()
    await until({
      what: 'the corrected reminder preview',
      check: async () => await reminder.getByRole(
        'button',
        {
          name: 'Add',
          exact: true,
        },
      ).isEnabled(),
    })
    await reminder.getByRole(
      'button',
      {
        name: 'Add',
        exact: true,
      },
    ).click()
    await until({
      what: 'the corrected reminder saved',
      check: () => readSchedules().some(row => row.schedule?.title === 'Review the result' && row.schedule.action.kind === 'reminder'),
    })
    const reminderEditor = page.getByRole(
      'dialog',
      {
        name: 'Review the result',
        exact: true,
      },
    )

    const chooseRepeat = async ({ label }: { label: string }) => {
      await reminderEditor.getByRole(
        'combobox',
        {
          name: 'Repeat',
          exact: true,
        },
      ).click()
      await page.getByRole(
        'option',
        {
          name: label,
          exact: true,
        },
      ).click()
    }

    const reminderWhen = () => readSchedules().find(row => row.schedule?.title === 'Review the result')?.schedule?.when
    await chooseRepeat({ label: 'Every hour' })
    await until({
      what: 'the hourly repeat saved',
      check: () => {
        const when = reminderWhen()

        return when?.kind === 'interval' && when.hours === 1
      },
    })
    await chooseRepeat({ label: 'Chosen weekdays' })
    await reminderEditor.getByRole(
      'button',
      {
        name: 'Sunday',
        exact: true,
      },
    ).click()
    await until({
      what: 'chosen weekdays saved',
      check: () => {
        const when = reminderWhen()

        return when?.kind === 'weekdays' && when.days.includes(0)
      },
    })
    await reminderEditor.getByRole(
      'button',
      {
        name: `Date in ${ZONE}`,
        exact: true,
      },
    ).click()
    await page.getByRole(
      'button',
      {
        name: '2027-01-02',
        exact: true,
      },
    ).click()
    await chooseRepeat({ label: 'Once' })
    await until({
      what: 'the exact one-time moment saved',
      check: () => {
        const when = reminderWhen()

        return when?.kind === 'once' && when.at === '2027-01-02T12:01:00.000Z'
      },
    })
    const timeField = reminderEditor.getByRole(
      'textbox',
      {
        name: `Time in ${ZONE}`,
        exact: true,
      },
    )
    await timeField.fill('25:99')
    await timeField.press('Tab')
    await until({
      what: 'the refused preview shown for the saved entry',
      check: async () => await reminderEditor.getByRole('alert').count() > 0,
    })
    await timeField.fill('10:15')
    await until({
      what: 'the valid preview ready without a new blur',
      check: async () => await reminderEditor.getByRole('alert').count() === 0
        && await reminderEditor.getByText('Checking…').count() === 0,
    })
    expect(reminderWhen()).toMatchObject({
      kind: 'once',
      at: '2027-01-02T12:01:00.000Z',
    })
    await timeField.press('Tab')
    await until({
      what: 'the valid time saved after a new blur',
      check: () => {
        const when = reminderWhen()

        return when?.kind === 'once' && when.at === '2027-01-02T15:15:00.000Z'
      },
    })
    await page.getByRole(
      'button',
      {
        name: 'Back to Schedules',
        exact: true,
      },
    ).click()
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
        'Synthetic task for run navigation.',
      ],
    })
    const madeTask = await titan.task({ key: 'scheduled-result' })
    recordSchedule({
      saved: readSchedules().find(row => row.id === id)!,
      now: Date.parse(AT),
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
          taskId: madeTask.id,
          detail: 'Previous run needs you',
        },
      },
    })
    await until({
      what: 'a run arriving without refreshing the page',
      check: async () => await window.getByText(
        'Skipped · Previous run needs you',
        { exact: true },
      ).count() > 0,
    })
    const outcomeRow = window.locator(`article[data-schedule-id="${id}"]`)
    await window.getByRole(
      'button',
      {
        name: 'Actions for Review the guide',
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
      what: 'the entry switched off beside its recorded outcome',
      check: async () => readSchedules().find(row => row.id === id)?.schedule?.enabled === false
        && await outcomeRow.getByText(
          'Off ·',
          { exact: true },
        ).count() === 1,
    })
    expect(await outcomeRow.getByText(
      'Skipped · Previous run needs you',
      { exact: true },
    ).count()).toBe(1)
    expect(await outcomeRow.getByText(/^Next /).count()).toBe(0)
    expect(await outcomeRow.getByRole(
      'button',
      { name: /Open task/ },
    ).getAttribute('data-task-ref')).toBe(madeTask.id)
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
    const detail = page.getByRole(
      'dialog',
      {
        name: 'Review the guide',
        exact: true,
      },
    )
    const firstRun = await detail.locator('[data-run-id]').first()
      .elementHandle()

    for (let index = 0; index < 55; index++) {
      recordSchedule({
        saved: readSchedules().find(row => row.id === id)!,
        actor: 'test',
        now: Date.parse(AT) + index + 1,
        change: {
          t: 'schedule.run',
          run: {
            id: randomUUID(),
            scheduleId: id,
            dueAt: AT,
            recordedAt: new Date(Date.parse(AT) + index + 1).toISOString(),
            late: false,
            status: 'due',
            notification: 'queued',
          },
        },
      })
    }

    await until({
      what: 'the latest run page arriving live',
      check: async () => await detail.locator('[data-run-id]').count() >= 50,
    })
    await detail.locator('.overflow-y-auto').evaluate(element => {
      element.scrollTop = element.scrollHeight
    })
    await until({
      what: 'older pages filling the live history without a gap',
      check: async () => await detail.locator('[data-run-id]').count() === 56,
    })
    expect(await firstRun!.evaluate(node => node.isConnected)).toBe(true)
    const runTask = detail.getByRole(
      'button',
      { name: /Open task/ },
    )
    expect(await runTask.getAttribute('data-task-ref')).toBe(madeTask.id)
    await runTask.click()
    await until({
      what: 'the recorded task opens from its run',
      check: async () => await page.locator(`[data-task="${madeTask.id}"][data-tab]`).count() > 0,
    })
    await page.goto(`http://127.0.0.1:${app.port()}/titan/${titan.id}/?schedule=${randomUUID()}`)
    await until({
      what: 'a missing entry returning to the list',
      check: async () => await page.getByText(
        'This schedule is no longer available.',
        { exact: true },
      ).isVisible(),
    })
    expect(new URL(page.url()).searchParams.has('schedule')).toBe(false)
  },
)

test(
  'a new one-time entry starts at the next whole hour, skips one under ten minutes away, advances while untouched and keeps a chosen time that passes',
  async () => {
    onTestFinished(() => {
      vi.unstubAllEnvs()
    })
    vi.stubEnv(
      'TZ',
      ZONE,
    )
    const stamp = ({ time }: { time: string }) => `2027-01-01T${time}Z`
    const clock = useFakeClock({
      now: stamp({ time: '17:30:00.000' }),
      dateOnly: true,
    })
    const titan = await app.titan()
    const page = await openTitan({
      port: app.port(),
      titanId: titan.id,
      timezone: 'Asia/Tokyo',
      locale: 'en-US',
      reducedMotion: true,
      beforeLoad: async ({ page }) => {
        await page.clock.setFixedTime(new Date(stamp({ time: '17:30:00.000' })))
      },
    })

    const moveClock = async ({ at }: { at: string }) => {
      clock.set({ at })
      await page.clock.setFixedTime(new Date(at))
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
    const form = page.getByRole(
      'dialog',
      {
        name: 'New schedule',
        exact: true,
      },
    )
    const timeField = form.getByRole(
      'textbox',
      {
        name: `Time in ${ZONE}`,
        exact: true,
      },
    )
    const reminderText = form.getByRole(
      'textbox',
      {
        name: 'Message to the Titan',
        exact: true,
      },
    )
    const shownTime = async () => (await timeField.inputValue()).replace(
      /\s/g,
      ' ',
    )

    const openNew = async ({ at }: { at: string }) => {
      await moveClock({ at })
      await list.getByRole(
        'button',
        {
          name: 'New',
          exact: true,
        },
      ).click()
    }

    const closeNew = async () => {
      await form.getByRole(
        'button',
        {
          name: 'Back to Schedules',
          exact: true,
        },
      ).click()
    }

    for (const start of [
      {
        at: '17:30:00.000',
        time: '1:00 PM',
        next: /^today at 1:00\sPM$/,
      },
      {
        at: '17:50:00.000',
        time: '1:00 PM',
        next: /^today at 1:00\sPM$/,
      },
      {
        at: '17:50:00.001',
        time: '2:00 PM',
        next: /^today at 2:00\sPM$/,
      },
      {
        at: '04:50:30.000',
        time: '1:00 AM',
        next: /^tomorrow at 1:00\sAM$/,
      },
    ]) {
      await openNew({ at: stamp({ time: start.at }) })
      expect(await shownTime()).toBe(start.time)
      await until({
        what: `the preview of ${start.time} from ${start.at}`,
        check: async () => await form.getByText(start.next).isVisible(),
      })
      await closeNew()
    }

    await openNew({ at: stamp({ time: '17:30:00.000' }) })
    await reminderText.fill('Stretch')
    expect(await shownTime()).toBe('1:00 PM')
    await moveClock({ at: stamp({ time: '18:00:00.000' }) })
    await until({
      what: 'the untouched start moving to the next hour',
      check: async () => await shownTime() === '2:00 PM',
    })
    expect(await reminderText.textContent()).toBe('Stretch')
    expect(await form.getByRole('alert').count()).toBe(0)
    await timeField.fill('3:00 PM')
    await until({
      what: 'the chosen time ready',
      check: async () => await form.getByRole(
        'button',
        {
          name: 'Add',
          exact: true,
        },
      ).isEnabled(),
    })
    await moveClock({ at: stamp({ time: '20:00:00.000' }) })
    await until({
      what: 'one message at the time field',
      check: async () => await form.getByRole('alert').count() === 1
        && await form.getByRole('alert').filter({ hasText: 'That time has passed' })
          .count() === 1,
    })
    expect(await shownTime()).toBe('3:00 PM')
    expect(await reminderText.textContent()).toBe('Stretch')
    expect(await form.getByRole(
      'button',
      {
        name: 'Add',
        exact: true,
      },
    ).isDisabled()).toBe(true)
    expect(readSchedules().some(row => row.schedule?.title === 'Stretch')).toBe(false)
    await timeField.fill('4:00 PM')
    await until({
      what: 'the message gone and the later time ready',
      check: async () => await form.getByRole('alert').count() === 0
        && await form.getByRole(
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
    const stretch = await until({
      what: 'the kept draft saved at the later time',
      check: () => readSchedules().find(row => row.schedule?.title === 'Stretch'),
    })
    expect(stretch.schedule?.when).toEqual({
      kind: 'once',
      at: '2027-01-01T21:00:00.000Z',
    })
    await page.getByRole(
      'button',
      {
        name: 'Back to Schedules',
        exact: true,
      },
    ).click()
    await openNew({ at: '2027-11-07T05:20:00.000Z' })
    await reminderText.fill('Keep the chosen repeated hour')
    await timeField.fill('1:30 AM')
    await until({
      what: 'the first occurrence of the repeated hour resolved',
      check: async () => await form.getByRole(
        'button',
        {
          name: 'Add',
          exact: true,
        },
      ).isEnabled(),
    })
    await moveClock({ at: '2027-11-07T06:10:00.000Z' })
    await until({
      what: 'a chosen first-hour moment stays expired when the clock repeats',
      check: async () => await form.getByRole('alert').filter({ hasText: 'That time has passed' })
        .count() === 1,
    })
    expect(await shownTime()).toBe('1:30 AM')
    expect(await reminderText.textContent()).toBe('Keep the chosen repeated hour')
    expect(await form.getByRole(
      'button',
      {
        name: 'Add',
        exact: true,
      },
    ).isDisabled()).toBe(true)
  },
)

test(
  'focusing and leaving the time of an unchanged past one-time entry sends no save and shows no refusal',
  async () => {
    onTestFinished(() => {
      vi.unstubAllEnvs()
    })
    vi.stubEnv(
      'TZ',
      ZONE,
    )
    const clock = useFakeClock({
      now: '2027-01-01T12:00:00.000Z',
      dateOnly: true,
    })
    const titan = await app.titan()
    const id = await seed({
      titan,
      title: 'Past reminder',
      when: {
        kind: 'once',
        at: '2027-01-01T13:00:00.000Z',
      },
    })
    clock.set({ at: '2027-01-01T14:00:00.000Z' })
    let saves = 0
    const page = await openTitan({
      port: app.port(),
      titanId: titan.id,
      timezone: 'Asia/Tokyo',
      locale: 'en-US',
      reducedMotion: true,
      beforeLoad: async ({ page }) => {
        await page.clock.setFixedTime(new Date('2027-01-01T14:00:00.000Z'))
        await page.routeWebSocket(
          /\/ws(\?|$)/,
          socket => {
            const server = socket.connectToServer()
            socket.onMessage(message => {
              const sent = JSON.parse(String(message))

              if (sent.name === 'schedule' && sent.args?.includes('--save')) {
                saves++
              }

              server.send(message)
            })
            server.onMessage(message => socket.send(message))
          },
        )
      },
    })
    await page.getByRole(
      'button',
      {
        name: 'Schedules',
        exact: true,
      },
    ).click()
    await page.getByRole(
      'dialog',
      {
        name: 'Schedules',
        exact: true,
      },
    ).getByRole(
      'button',
      {
        name: 'Past reminder',
        exact: true,
      },
    )
      .click()
    const editor = page.getByRole(
      'dialog',
      {
        name: 'Past reminder',
        exact: true,
      },
    )
    const timeField = editor.getByRole(
      'textbox',
      {
        name: `Time in ${ZONE}`,
        exact: true,
      },
    )
    expect((await timeField.inputValue()).replace(
      /\s/g,
      ' ',
    )).toBe('8:00 AM')
    await timeField.focus()
    await timeField.press('Tab')
    await nextFrames({
      page,
      count: 2,
    })
    expect(saves).toBe(0)
    expect(await editor.getByRole('alert').count()).toBe(0)
    expect(await page.getByRole('alert').filter({ hasText: 'future date and time' })
      .count()).toBe(0)
    expect(readSchedules().find(row => row.id === id)?.schedule?.when).toEqual({
      kind: 'once',
      at: '2027-01-01T13:00:00.000Z',
    })
  },
)

test(
  'Alt+K opens the window and search narrows the list',
  async () => {
    const titan = await app.titan()
    await seed({
      titan,
      title: 'Water the plants',
    })
    await seed({
      titan,
      title: 'Review the guide',
    })
    const page = await openTitan({
      port: app.port(),
      titanId: titan.id,
      reducedMotion: true,
    })
    await page.keyboard.press('Alt+KeyK')
    const list = page.getByRole(
      'dialog',
      {
        name: 'Schedules',
        exact: true,
      },
    )
    await until({
      what: 'both entries in the list',
      check: async () => await list.getByText(
        'Water the plants',
        { exact: true },
      ).isVisible() && await list.getByText(
        'Review the guide',
        { exact: true },
      ).isVisible(),
    })
    await list.getByRole(
      'combobox',
      {
        name: 'Search schedules',
        exact: true,
      },
    ).fill('plants')
    await until({
      what: 'the list narrowed to the match',
      check: async () => await list.getByText(
        'Review the guide',
        { exact: true },
      ).count() === 0,
    })
    expect(await list.getByText(
      'Water the plants',
      { exact: true },
    ).isVisible()).toBe(true)
    await page.keyboard.press('Escape')
    await page.keyboard.press('Escape')
    await page.keyboard.press('ControlOrMeta+KeyS')
    await page.mouse.move(
      700,
      500,
    )
    await page.keyboard.press('Alt+KeyK')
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
    const title = form.getByRole(
      'textbox',
      {
        name: 'Message to the Titan',
        exact: true,
      },
    )
    await title.fill('Draft survives')
    await page.mouse.move(
      700,
      2,
    )
    await page.mouse.move(
      700,
      500,
    )
    expect(await form.isVisible()).toBe(true)
    expect(await title.textContent()).toBe('Draft survives')
  },
)

test(
  'list and New fit the same frame on a phone and desktop in both themes',
  async () => {
    onTestFinished(() => {
      vi.unstubAllEnvs()
    })
    vi.stubEnv(
      'TZ',
      'America/Sao_Paulo',
    )
    const at = '2027-01-01T16:00:00.000Z'
    useFakeClock({
      now: at,
      dateOnly: true,
    })
    const titan = await app.titan()
    await app.titan()
    const when: Schedule['when'] = {
      kind: 'daily',
      firstDate: '2027-01-01',
      time: '09:00',
    }
    await seed({
      titan,
      when,
    })
    await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--key',
        'picture-task',
        '--title',
        'Review the guide',
        '--brief',
        'Synthetic task for schedule pictures.',
      ],
    })
    const made = await titan.task({ key: 'picture-task' })

    for (const outcome of [
      {
        title: 'Late run',
        status: 'started',
        late: true,
        detail: 'Computer was off',
      },
      {
        title: 'Skipped run',
        status: 'skipped',
        late: false,
        detail: 'Previous run needs you',
      },
      {
        title: 'Failed run',
        status: 'failed',
        late: false,
        detail: 'Worker could not start',
      },
    ] as const) {
      const id = await seed({
        titan,
        when,
        title: outcome.title,
        worker: true,
      })
      recordSchedule({
        saved: readSchedules().find(row => row.id === id)!,
        now: Date.parse(at),
        actor: 'test',
        change: {
          t: 'schedule.run',
          run: {
            id: randomUUID(),
            scheduleId: id,
            dueAt: '2027-01-01T12:00:00.000Z',
            recordedAt: at,
            status: outcome.status,
            late: outcome.late,
            taskId: made.id,
            detail: outcome.detail,
          },
        },
      })
    }

    const output = process.env.OTHRYS_SCHEDULE_PICTURES

    if (output) {
      mkdirSync(
        output,
        { recursive: true },
      )
    }

    for (const width of [
      360,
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
          touch: width < 1440,
          locale: 'en-US',
          beforeLoad: async ({ page }) => {
            await page.clock.setFixedTime(new Date(at))
          },
          reducedMotion: true,
        })
        await page.emulateMedia({ colorScheme: theme })
        const bar = page.getByRole(
          'banner',
          { name: 'Othrys navigation' },
        )
        await until({
          what: 'the navigation fitting its width',
          check: () => bar.evaluate(element => {
            const bounds = element.getBoundingClientRect()
            const groups = [...element.querySelectorAll('nav')].map(nav => nav.getBoundingClientRect())

            const inside = groups.every(rect => {
              return rect.left >= bounds.left && rect.right <= bounds.right
            })

            return element.scrollWidth <= element.clientWidth && inside && groups.every((
              rect,
              index,
            ) => index === 0 || rect.left >= groups[index - 1]!.right)
          }),
        })
        expect(await page.getByRole(
          'button',
          {
            name: 'Hypnos',
            exact: true,
          },
        ).isVisible()).toBe(true)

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
        expect(await list.getByText(
          'Daily at 9:00 AM',
          { exact: true },
        ).count()).toBe(4)
        expect(await list.getByText(
          'Next tomorrow',
          { exact: true },
        ).count()).toBe(1)

        for (const title of [
          'Late run',
          'Skipped run',
          'Failed run',
        ]) {
          const row = list.locator('article').filter({
            has: page.getByRole(
              'button',
              {
                name: title,
                exact: true,
              },
            ),
          })
          expect(await row.getByText(/^Next /).count()).toBe(0)
          expect(await row.getByRole(
            'button',
            { name: /Open task/ },
          ).getAttribute('data-task-ref')).toBe(made.id)
        }

        expect(await list.getByText(
          'Times in America/Sao_Paulo',
          { exact: true },
        ).isVisible()).toBe(true)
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
        const dateField = form.getByRole(
          'button',
          {
            name: 'Date in America/Sao_Paulo',
            exact: true,
          },
        )
        const timeField = form.getByRole(
          'textbox',
          {
            name: 'Time in America/Sao_Paulo',
            exact: true,
          },
        )
        const dateBounds = await dateField.boundingBox()
        const timeBounds = await timeField.boundingBox()
        expect(dateBounds?.height).toBe(timeBounds?.height)
        expect(await timeField.inputValue()).toMatch(/AM|PM/)
        const nextFrame = await form.boundingBox()
        expect(nextFrame?.height).toBe(frame?.height)
        expect(nextFrame?.width).toBe(frame?.width)
        const fits = await form.evaluate(element => element.scrollWidth <= element.clientWidth)
        expect(fits).toBe(true)

        if (output) {
          await page.screenshot({
            path: join(
              output,
              `reminder-${width}-${theme}.png`,
            ),
          })
        }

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
              `worker-${width}-${theme}.png`,
            ),
          })
        }

        await page.context().close()
      }
    }
  },
)

test(
  'an entry whose Titan was removed stays listed with its reason and is deleted after confirmation',
  async () => {
    const titan = await app.titan()
    const id = await seed({
      titan,
      title: 'Orphaned reminder',
    })
    onTestFinished(() => {
      deleteSchedule({
        id,
        actor: 'test',
        now: Date.parse(AT),
      })
    })
    const saved = readSchedules().find(row => row.id === id)!
    recordSchedule({
      saved,
      now: Date.parse(AT),
      actor: 'othrys',
      change: {
        t: 'schedule.saved',
        schedule: {
          ...saved.schedule!,
          titanId: 'removed-titan',
        },
      },
    })
    const page = await openTitan({
      port: app.port(),
      titanId: titan.id,
      reducedMotion: true,
    })
    await page.keyboard.press('Alt+KeyK')
    const list = page.getByRole(
      'dialog',
      {
        name: 'Schedules',
        exact: true,
      },
    )
    await until({
      what: 'the entry listed with its reason',
      check: async () => await list.getByText(
        'Titan was removed',
        { exact: true },
      ).isVisible(),
    })
    await list.getByRole(
      'button',
      {
        name: 'Orphaned reminder',
        exact: true,
      },
    ).click()
    const entry = page.getByRole(
      'dialog',
      {
        name: 'Orphaned reminder',
        exact: true,
      },
    )
    expect(await entry.getByRole('combobox').count()).toBe(1)
    expect(await entry.getByRole(
      'button',
      {
        name: 'Back to Schedules',
        exact: true,
      },
    ).count()).toBe(1)
    expect(await entry.getByRole(
      'textbox',
      { name: 'Message to the Titan' },
    ).count()).toBe(0)
    await entry.getByRole(
      'button',
      {
        name: 'Delete',
        exact: true,
      },
    ).click()
    await page.getByRole(
      'dialog',
      {
        name: 'Delete Orphaned reminder?',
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
      check: () => !readSchedules().some(row => row.id === id),
    })
  },
)

test(
  'history loads only for an open entry and optimistic deletion removes its Recent rows',
  async () => {
    const titan = await app.titan()
    const id = await seed({ titan })
    onTestFinished(() => deleteSchedule({
      id,
      actor: 'test',
      now: Date.parse(AT),
    }))

    const addRun = ({ index }: { index: number }) => {
      const runId = randomUUID()
      recordSchedule({
        saved: readSchedules().find(row => row.id === id)!,
        actor: 'test',
        now: Date.parse(AT) + index,
        change: {
          t: 'schedule.run',
          run: {
            id: runId,
            scheduleId: id,
            dueAt: AT,
            recordedAt: new Date(Date.parse(AT) + index).toISOString(),
            late: false,
            status: 'due',
            notification: 'queued',
          },
        },
      })

      return runId
    }

    for (let index = 0; index < 51; index++) {
      addRun({ index })
    }

    let historyReads = 0
    let releaseDelete: (() => void) | undefined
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

              if (sent.name === 'schedule' && sent.args?.includes('--before')) {
                historyReads++
              }

              if (sent.name === 'schedule' && sent.args?.includes('--delete')) {
                releaseDelete = () => server.send(message)

                return
              }

              server.send(message)
            })
            server.onMessage(message => socket.send(message))
          },
        )
      },
    })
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
      what: 'five global Recent rows',
      check: async () => await list.locator('[data-run-id]').count() === 5,
    })
    await nextFrames({
      page,
      count: 2,
    })
    expect(historyReads).toBe(0)
    await list.getByRole(
      'button',
      {
        name: 'Review the guide',
        exact: true,
      },
    ).click()
    const entry = page.getByRole(
      'dialog',
      {
        name: 'Review the guide',
        exact: true,
      },
    )
    await until({
      what: 'the selected history loaded without scrolling',
      check: async () => await entry.locator('[data-run-id]').count() === 51,
    })
    expect(historyReads).toBeGreaterThan(0)
    await entry.getByRole(
      'button',
      {
        name: 'Back to Schedules',
        exact: true,
      },
    ).click()
    const reads = historyReads
    const next = addRun({ index: 51 })
    await until({
      what: 'a new Recent run while the entry is closed',
      check: async () => await list.locator(`[data-run-id="${next}"]`).count() === 1,
    })
    await nextFrames({
      page,
      count: 2,
    })
    expect(historyReads).toBe(reads)

    try {
      await list.getByRole(
        'button',
        {
          name: 'Actions for Review the guide',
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
          name: 'Delete Review the guide?',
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
        what: 'optimistic removal of list and Recent rows',
        check: async () => await list.locator('[data-run-id]').count() === 0 && await list.locator('[data-schedule-id]').count() === 0,
      })
      await until({
        what: 'the delete command held without blocking heartbeats',
        check: () => !!releaseDelete,
      })
      expect(readSchedules().some(row => row.id === id)).toBe(true)
    } finally {
      releaseDelete?.()
    }

    await until({
      what: 'the deletion saved',
      check: () => !readSchedules().some(row => row.id === id),
    })
  },
)
