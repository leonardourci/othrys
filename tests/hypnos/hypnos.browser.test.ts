// Runs for: apps/server/cli, apps/web/src/shared, apps/web/src/memory, apps/server/hypnos, apps/server/memory, apps/server/machines, apps/server/connection, apps/server/schedules, apps/server/app, apps/web/src/hypnos, apps/web/src/app, apps/web/src/connection, apps/web/src/machines, apps/server/chat, apps/web/src/chat, apps/web/src/tasks
import { readDrafts } from '#chat/drafts/files.ts'
import { othrysHome } from '#store/paths.ts'
import { workerLine } from '../setup/worker-log.ts'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeAll, expect, onTestFinished, test } from 'vitest'
import { nightWorkspace } from '#hypnos/workspace.ts'
import { fakeInhibitor } from '../setup/fake-inhibitor.ts'
import { useFakeClock } from '../setup/clock.ts'
import { fakeVitals } from '../setup/vitals.ts'
import { startOthrys, until, type Othrys, type Titan } from '../setup/othrys.ts'
import { openTitan } from '../setup/browser/page.ts'

const NOW = '2030-12-27T22:00:00.000Z'
const WAKE = '2030-12-28T07:30:00.000Z'
const RULES = 'Continue approved work. Keep evidence with each result. Leave unsettled product choices for morning.'
const NOTE = 'Finish the guide first. Leave archive choices for morning.'
const SCREENSHOTS = join(
  process.env.TMPDIR!,
  'screenshots',
)
let app: Othrys

beforeAll(async () => {
  app = await startOthrys({ hypnosKeepAwake: fakeInhibitor().options })
  mkdirSync(
    SCREENSHOTS,
    { recursive: true },
  )
})

const hypnos = ({
  titan,
  args = [],
}: {
  titan: Titan
  args?: string[]
}) => titan.owner({
  args: [
    'hypnos',
    ...args,
  ],
})

async function waitForHypnosEntry({ page }: { page: Awaited<ReturnType<typeof openTitan>> }) {
  await page.getByRole(
    'button',
    {
      name: 'Settings',
      exact: true,
    },
  ).waitFor()
  const entry = page.getByRole(
    'button',
    {
      name: 'Hypnos',
      exact: true,
    },
  )
  await entry.waitFor()
  expect(await entry.count()).toBe(1)
}

async function captureTonight({
  page,
  scene,
}: {
  page: Awaited<ReturnType<typeof openTitan>>
  scene: string
}) {
  for (const width of [
    1440,
    390,
  ]) {
    await page.setViewportSize({
      width,
      height: width === 390 ? 844 : 900,
    })

    for (const colorScheme of [
      'light',
      'dark',
    ] as const) {
      await page.emulateMedia({ colorScheme })
      await page.screenshot({
        path: join(
          SCREENSHOTS,
          `${scene}-${width}-${colorScheme}.png`,
        ),
      })
      const fits = await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)
      expect(fits).toBe(true)
    }
  }
}

async function workspace({ name }: { name: string }) {
  const titan = await app.titan()
  await titan.owner({
    args: [
      'polis',
      '--new',
      '--name',
      name,
      '--accounts',
      'claude:test,codex:test',
    ],
  })
  await titan.owner({
    args: [
      'titan',
      'set',
      '--polis',
      name,
      '--name',
      'Poseidon',
      '--icon',
      'poseidon',
    ],
  })
  await titan.owner({ args: ['pause'] })

  return titan
}

function computerClock() {
  const previousZone = process.env.TZ
  process.env.TZ = 'UTC'
  onTestFinished(() => {
    if (previousZone === undefined) {
      delete process.env.TZ
    } else {
      process.env.TZ = previousZone
    }
  })

  return useFakeClock({
    now: NOW,
    dateOnly: true,
  })
}

test(
  'Tonight edits the saved night and shows actual protection in the computer timezone on desktop and phone',
  async () => {
    computerClock()
    const titan = await workspace({ name: 'workshop-tonight' })
    const vitals = await fakeVitals({
      battery: {
        percent: 63,
        pluggedIn: false,
      },
    })
    await titan.owner({
      args: [
        'settings',
        'set',
        '--json',
        JSON.stringify({
          machines: {
            here: vitals.address,
            others: [],
          },
        }),
      ],
    })
    await hypnos({
      titan,
      args: [
        '--rules',
        RULES,
      ],
    })
    await hypnos({
      titan,
      args: [
        '--start',
        '--wake-at',
        WAKE,
        '--note',
        NOTE,
      ],
    })
    onTestFinished(async () => {
      await hypnos({
        titan,
        args: ['--end'],
      })
    })
    const page = await openTitan({
      port: app.port(),
      titanId: titan.id,
      engine: 'chromium',
      reducedMotion: true,
      timezone: 'Asia/Tokyo',
      locale: 'en-GB',
      recordVideo: { dir: SCREENSHOTS },
    })
    await waitForHypnosEntry({ page })
    await page.getByRole(
      'button',
      {
        name: 'Hypnos',
        exact: true,
      },
    ).click()
    const window = page.getByRole(
      'dialog',
      {
        name: 'Tonight',
        exact: true,
      },
    )
    await window.waitFor()
    await window.getByRole(
      'group',
      {
        name: 'Wake · UTC',
        exact: true,
      },
    ).waitFor()
    await window.getByText(
      'On battery · 63%',
      { exact: true },
    ).waitFor()
    await window.getByText(
      'Stays awake',
      { exact: true },
    ).waitFor()
    await window.getByText(
      'Held',
      { exact: true },
    ).waitFor()
    const originalSize = await window.boundingBox()
    expect(originalSize).not.toBeNull()

    await captureTonight({
      page,
      scene: 'tonight',
    })

    await page.setViewportSize({
      width: 1440,
      height: 900,
    })
    await window.getByRole(
      'textbox',
      {
        name: 'Tonight only',
        exact: true,
      },
    ).fill('Keep the existing navigation.')
    await window.getByRole(
      'textbox',
      {
        name: 'Tonight only',
        exact: true,
      },
    ).press('Tab')
    await until({
      what: 'the one-night note to be saved',
      check: async () => (await hypnos({ titan })).night.note === 'Keep the existing navigation.',
    })
    await window.getByRole(
      'textbox',
      {
        name: 'Night rules',
        exact: true,
      },
    ).fill('Continue approved work. Keep the guide concise.')
    await window.getByRole(
      'textbox',
      {
        name: 'Night rules',
        exact: true,
      },
    ).press('Tab')
    await until({
      what: 'the same Markdown rules file to be edited',
      check: () => readFileSync(
        nightWorkspace({ polis: 'workshop-tonight' }).rulesFile,
        'utf8',
      ) === 'Continue approved work. Keep the guide concise.',
    })
    expect((await hypnos({ titan })).night.rules).toBe(RULES)
    await window.getByRole(
      'button',
      {
        name: 'Use tonight',
        exact: true,
      },
    ).click()
    await until({
      what: 'the explicit rule version to apply',
      check: async () => (await hypnos({ titan })).night.rules === 'Continue approved work. Keep the guide concise.',
    })
    await window.getByRole(
      'textbox',
      {
        name: 'Wake time',
        exact: true,
      },
    ).fill('08:45')
    await window.getByRole(
      'textbox',
      {
        name: 'Wake time',
        exact: true,
      },
    ).press('Enter')
    await until({
      what: 'the computer-local wake time to be saved',
      check: async () => (await hypnos({ titan })).night.wakeAt === '2030-12-28T08:45:00.000Z',
    })
    const changed = await hypnos({ titan })
    expect(changed.notificationHold.until).toBe('2030-12-28T08:45:00.000Z')
    expect(changed.night.note).toBe('Keep the existing navigation.')
    expect((await window.boundingBox())?.height).toBe(originalSize!.height)
    const wakeTime = window.getByRole(
      'textbox',
      {
        name: 'Wake time',
        exact: true,
      },
    )
    await wakeTime.fill('25:90')
    await wakeTime.press('Enter')
    await window.getByRole('alert').waitFor()
    expect((await hypnos({ titan })).night.wakeAt).toBe('2030-12-28T08:45:00.000Z')
    await wakeTime.fill('8:45')
    await wakeTime.press('Enter')
    await window.getByRole(
      'button',
      {
        name: 'Good morning',
        exact: true,
      },
    ).click()
    await until({
      what: 'the night to end from its window',
      check: async () => (await hypnos({ titan })).night === null,
    })
    expect((await hypnos({ titan })).keepAwake.state).toBe('inactive')
  },
)

test(
  'complete remembered rules start immediately and a second Titan sees the same mode without a refresh',
  async () => {
    computerClock()
    const titan = await workspace({ name: 'workshop-start' })
    await hypnos({
      titan,
      args: [
        '--rules',
        RULES,
      ],
    })
    await hypnos({
      titan,
      args: [
        '--start',
        '--wake-at',
        WAKE,
        '--note',
        'This old one-night note must not repeat.',
      ],
    })
    await hypnos({
      titan,
      args: ['--end'],
    })
    const previous = await hypnos({ titan })
    await hypnos({
      titan,
      args: [
        '--catch-up',
        '--night',
        previous.unopenedNight,
        '--opened',
      ],
    })

    onTestFinished(async () => {
      await hypnos({
        titan,
        args: ['--end'],
      })
    })
    const second = await app.titan()
    await second.owner({
      args: [
        'titan',
        'set',
        '--polis',
        'workshop-start',
      ],
    })
    await second.owner({ args: ['pause'] })
    const page = await openTitan({
      port: app.port(),
      titanId: titan.id,
      engine: 'chromium',
      reducedMotion: true,
    })
    const other = await openTitan({
      port: app.port(),
      titanId: second.id,
      engine: 'chromium',
      reducedMotion: true,
    })
    await waitForHypnosEntry({ page })
    expect(await page.getByRole(
      'button',
      {
        name: 'Hypnos',
        exact: true,
      },
    ).getAttribute('data-state')).not.toBe('unread')
    await page.getByRole(
      'button',
      {
        name: 'Hypnos',
        exact: true,
      },
    ).click()
    await until({
      what: 'saved rules to start without review',
      check: async () => (await hypnos({ titan })).night !== null,
    })
    const started = await hypnos({ titan })
    expect(started.night.rules).toBe(RULES)
    expect(started.night.note).toBe('')
    expect(started.night.wakeAt).toBe(WAKE)
    expect(await page.getByRole('dialog').count()).toBe(0)
    await until({
      what: 'the other Titan to see the active workspace night',
      check: async () => (await other.getByRole(
        'button',
        {
          name: 'Hypnos',
          exact: true,
        },
      ).getAttribute('aria-pressed')) === 'true',
    })
    await second.owner({
      args: [
        'hypnos',
        '--end',
      ],
    })
    await until({
      what: 'both buttons to see the ended night without reloading',
      check: async () => (await page.getByRole(
        'button',
        {
          name: 'Hypnos',
          exact: true,
        },
      ).getAttribute('aria-pressed')) === 'false',
    })
  },
)

test(
  'a first night asks for missing rules and wake time through the ordinary Tonight window',
  async () => {
    computerClock()
    const titan = await workspace({ name: 'workshop-first-night' })
    onTestFinished(async () => {
      if ((await hypnos({ titan })).night) {
        await hypnos({
          titan,
          args: ['--end'],
        })
      }
    })
    const page = await openTitan({
      port: app.port(),
      titanId: titan.id,
      engine: 'chromium',
      reducedMotion: true,
      viewport: {
        width: 390,
        height: 844,
      },
      touch: true,
      locale: 'en-US',
    })
    await waitForHypnosEntry({ page })
    await page.getByRole(
      'button',
      {
        name: 'Hypnos',
        exact: true,
      },
    ).click()
    const window = page.getByRole(
      'dialog',
      {
        name: 'Tonight',
        exact: true,
      },
    )
    await window.waitFor()
    expect(await window.getByRole(
      'button',
      {
        name: 'Good night',
        exact: true,
      },
    ).isEnabled()).toBe(false)
    expect(await window.getByText(
      'workshop-first-night',
      { exact: true },
    ).count()).toBe(1)
    await captureTonight({
      page,
      scene: 'tonight-first-night',
    })
    await window.getByRole(
      'textbox',
      {
        name: 'Night rules',
        exact: true,
      },
    ).fill(RULES)
    await window.getByRole(
      'textbox',
      {
        name: 'Night rules',
        exact: true,
      },
    ).press('Tab')
    const clock = window.getByRole(
      'textbox',
      {
        name: 'Wake time',
        exact: true,
      },
    )

    await clock.fill('23:30')
    await clock.press('Enter')
    expect(await clock.inputValue()).toBe('11:30 PM')
    await window.getByText(
      'today · UTC',
      { exact: true },
    ).waitFor()

    for (const typed of [
      '730',
      '7:30',
      '07:30',
    ]) {
      await clock.fill(typed)
      await clock.press('Enter')
      expect(await clock.inputValue()).toBe('7:30 AM')
    }

    await window.getByText(
      'tomorrow · UTC',
      { exact: true },
    ).waitFor()
    await until({
      what: 'the saved rules to make Good night available',
      check: async () => window.getByRole(
        'button',
        {
          name: 'Good night',
          exact: true,
        },
      ).isEnabled(),
    })
    await captureTonight({
      page,
      scene: 'tonight-good-night',
    })
    await window.getByRole(
      'button',
      {
        name: 'Good night',
        exact: true,
      },
    ).click()
    await until({
      what: 'the first saved night to start',
      check: async () => (await hypnos({ titan })).night !== null,
    })
    expect((await hypnos({ titan })).night.rules).toBe(RULES)
    expect((await hypnos({ titan })).night.wakeAt).toBe(WAKE)
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    const midnightPage = await openTitan({
      port: app.port(),
      titanId: titan.id,
      engine: 'chromium',
      reducedMotion: true,
      locale: 'en-US-u-hc-h24',
    })
    await waitForHypnosEntry({ page: midnightPage })
    await midnightPage.getByRole(
      'button',
      {
        name: 'Hypnos',
        exact: true,
      },
    ).click()
    const midnightWindow = midnightPage.getByRole(
      'dialog',
      {
        name: 'Tonight',
        exact: true,
      },
    )
    const midnight = midnightWindow.getByRole(
      'textbox',
      {
        name: 'Wake time',
        exact: true,
      },
    )
    await midnight.fill('24:00')
    await midnight.press('Enter')
    await until({
      what: 'the h24 midnight to mean the next computer midnight',
      check: async () => (await hypnos({ titan })).night.wakeAt === '2030-12-28T00:00:00.000Z',
    })
    expect(await midnight.inputValue()).toBe('24:00')
    await midnight.focus()
    await midnight.press('Tab')
    expect(await midnightWindow.getByRole('alert').count()).toBe(0)
  },
)

test(
  'Tonight preserves file conflicts and uncertain edits across remote changes',
  async () => {
    computerClock()
    const titan = await workspace({ name: 'workshop-concurrent' })
    await hypnos({
      titan,
      args: [
        '--rules',
        RULES,
      ],
    })
    await hypnos({
      titan,
      args: [
        '--start',
        '--wake-at',
        WAKE,
      ],
    })
    onTestFinished(async () => {
      await hypnos({
        titan,
        args: ['--end'],
      })
    })
    let loseWake = false
    let holdEnd = false
    let holdWake = false
    const wakeRetries: (() => void)[] = []
    let holdRule = true
    const wakeIds: string[] = []
    const ruleSaves: (() => void)[] = []
    const ends: (() => void)[] = []
    const page = await openTitan({
      port: app.port(),
      titanId: titan.id,
      engine: 'chromium',
      reducedMotion: true,
      locale: 'en-GB',
      beforeLoad: ({ page }) => page.routeWebSocket(
        /\/ws(\?|$)/,
        socket => {
          const server = socket.connectToServer()
          socket.onMessage(message => {
            const sent = JSON.parse(String(message)) as {
              name?: string
              args?: string[]
            }
            const args = sent.args ?? []

            if (sent.name === 'hypnos' && args.includes('--wake-time')) {
              wakeIds.push(args[args.indexOf('--event-id') + 1]!)

              if (loseWake) {
                loseWake = false
                holdWake = true
                void socket.close()

                return
              }

              if (holdWake) {
                wakeRetries.push(() => server.send(message))

                return
              }
            }

            if (holdEnd && sent.name === 'hypnos' && args.includes('--end')) {
              ends.push(() => server.send(message))

              return
            }

            if (holdRule && sent.name === 'memory' && args[0] === 'save' && args[2] === 'Keep my draft rules.') {
              ruleSaves.push(() => server.send(message))

              return
            }

            server.send(message)
          })
        },
      ),
    })
    await waitForHypnosEntry({ page })
    await page.getByRole(
      'button',
      {
        name: 'Hypnos',
        exact: true,
      },
    ).click()
    const window = page.getByRole(
      'dialog',
      {
        name: 'Tonight',
        exact: true,
      },
    )
    await window.waitFor()
    const rulesFile = nightWorkspace({ polis: 'workshop-concurrent' }).rulesFile
    const rules = window.getByRole(
      'textbox',
      {
        name: 'Night rules',
        exact: true,
      },
    )
    await rules.fill('Keep my draft rules.')
    await rules.press('Tab')
    const releaseRules = await until({
      what: 'the draft rule save to wait at its network boundary',
      check: () => ruleSaves.shift(),
    })
    writeFileSync(
      rulesFile,
      'A concurrent rule edit.',
    )
    await window.getByText(
      'The rules changed elsewhere.',
      { exact: true },
    ).waitFor()
    expect(await rules.innerText()).toBe('Keep my draft rules.')
    holdRule = false
    releaseRules()
    await window.getByRole(
      'button',
      {
        name: 'Keep mine',
        exact: true,
      },
    ).click()
    await until({
      what: 'the explicit conflict choice to preserve the draft',
      check: () => readFileSync(
        rulesFile,
        'utf8',
      ) === 'Keep my draft rules.',
    })
    await window.getByRole(
      'button',
      {
        name: 'Use tonight',
        exact: true,
      },
    ).click()
    await until({
      what: 'the saved rules to apply explicitly',
      check: async () => (await hypnos({ titan })).night.rules === 'Keep my draft rules.',
    })
    const time = window.getByRole(
      'textbox',
      {
        name: 'Wake time',
        exact: true,
      },
    )
    holdWake = true
    await time.fill('23:30')
    await time.press('Enter')
    const releaseClock = await until({
      what: 'the clock edit to wait before its durable save',
      check: () => wakeRetries.shift(),
    })
    await window.getByText(
      'today · UTC',
      { exact: true },
    ).waitFor()
    expect((await hypnos({ titan })).night.wakeAt).toBe(WAKE)
    const note = window.getByRole(
      'textbox',
      {
        name: 'Tonight only',
        exact: true,
      },
    )
    await note.fill('A note while the wake edit waits.')
    await note.press('Tab')
    expect(await window.getByText(
      'today · UTC',
      { exact: true },
    ).count()).toBe(1)
    holdWake = false
    releaseClock()
    await until({
      what: 'the same-day wake to be saved',
      check: async () => (await hypnos({ titan })).night.wakeAt === '2030-12-27T23:30:00.000Z',
    })
    await until({
      what: 'the note queued behind the wake edit to be saved',
      check: async () => (await hypnos({ titan })).night.note === 'A note while the wake edit waits.',
    })
    wakeIds.length = 0
    const originalNight = (await hypnos({ titan })).night.id
    loseWake = true
    await time.fill('08:15')
    await time.press('Enter')
    await window.getByRole(
      'button',
      {
        name: 'Check again',
        exact: true,
      },
    ).waitFor()
    expect(await window.getByRole(
      'textbox',
      {
        name: 'Tonight only',
        exact: true,
      },
    ).isEditable()).toBe(false)
    writeFileSync(
      rulesFile,
      'A new saved rule while checking.',
    )
    await until({
      what: 'the separate rules update to be visible during uncertainty',
      check: async () => (await rules.innerText()) === 'A new saved rule while checking.',
    })
    expect(await window.getByRole(
      'button',
      {
        name: 'Use tonight',
        exact: true,
      },
    ).isDisabled()).toBe(true)
    await hypnos({
      titan,
      args: ['--end'],
    })
    await hypnos({
      titan,
      args: [
        '--start',
        '--wake-at',
        '2030-12-28T09:00:00.000Z',
      ],
    })
    await window.getByRole(
      'button',
      {
        name: 'Check again',
        exact: true,
      },
    ).click()
    const resumeWake = await until({
      what: 'the durable wake retry to wait at its network boundary',
      check: () => wakeRetries.shift(),
    })
    holdWake = false
    resumeWake()
    await window.getByText(/This workspace has a different night now/).waitFor()
    expect(await page.getByRole('alert').filter({ hasText: 'This workspace has a different night now' })
      .count()).toBe(1)
    expect(wakeIds.length).toBeGreaterThanOrEqual(2)
    expect(new Set(wakeIds).size).toBe(1)
    const replacement = (await hypnos({ titan })).night
    expect(replacement.id).not.toBe(originalNight)
    expect(replacement.wakeAt).toBe('2030-12-28T09:00:00.000Z')
    await hypnos({
      titan,
      args: [
        '--wake-at',
        '2030-12-28T10:00:00.000Z',
      ],
    })
    await until({
      what: 'the remote wake edit to reach the field',
      check: async () => (await time.inputValue()) === '10:00',
    })
    await hypnos({
      titan,
      args: ['--end'],
    })
    await window.getByRole(
      'button',
      {
        name: 'Good night',
        exact: true,
      },
    ).click()
    await until({
      what: 'the displayed wake suggestion to start the new night',
      check: async () => (await hypnos({ titan })).night?.wakeAt === '2030-12-28T10:00:00.000Z',
    })
    await page.getByRole(
      'button',
      {
        name: 'Hypnos',
        exact: true,
      },
    ).click()
    await window.waitFor()
    holdEnd = true
    await window.getByRole(
      'button',
      {
        name: 'Good morning',
        exact: true,
      },
    ).click()
    const releaseEnd = await until({
      what: 'the end command to wait at the network boundary',
      check: () => ends.shift(),
    })
    expect(await window.count()).toBe(0)
    expect(await page.getByRole(
      'button',
      {
        name: 'Hypnos',
        exact: true,
      },
    ).getAttribute('aria-pressed')).toBe('false')
    expect((await hypnos({ titan })).night).not.toBeNull()
    holdEnd = false
    releaseEnd()
    await until({
      what: 'the confirmed end to release the saved night',
      check: async () => (await hypnos({ titan })).night === null,
    })
  },
)

test(
  'morning opens from the unread sun, shares opened state and keeps decisions, results and older night links',
  async () => {
    const clock = computerClock()
    const titan = await workspace({ name: 'workshop-morning' })
    const destination = await app.titan()
    await destination.owner({
      args: [
        'titan',
        'set',
        '--polis',
        'workshop-morning',
        '--name',
        'Artemis',
      ],
    })
    await destination.owner({ args: ['pause'] })
    await hypnos({
      titan,
      args: [
        '--rules',
        RULES,
      ],
    })
    const started = await hypnos({
      titan,
      args: [
        '--start',
        '--wake-at',
        WAKE,
      ],
    })
    onTestFinished(async () => {
      await hypnos({
        titan,
        args: ['--end'],
      })
    })

    for (const [
      key,
      title,
    ] of [
        [
          'guide',
          'Publish the field guide',
        ],
        [
          'archive',
          'Choose archive retention',
        ],
      ]) {
      await titan.owner({
        args: [
          'task',
          'create',
          '--no-start',
          '--key',
          key!,
          '--title',
          title!,
        ],
      })
    }

    const guide = await titan.task({ key: 'guide' })
    const archive = await titan.task({ key: 'archive' })
    await hypnos({
      titan,
      args: [
        '--night',
        started.night.id,
        '--task',
        guide.id,
        '--result',
        'The field guide is ready to read.',
        '--state',
        'done',
        '--proof',
        'https://example.invalid/field-guide **Evidence** `guide`',
        '--event-id',
        'morning-guide',
      ],
    })
    await hypnos({
      titan,
      args: [
        '--night',
        started.night.id,
        '--task',
        archive.id,
        '--decision',
        'Keep the current archive policy.',
        '--why',
        'The new retention period needs your choice.',
        '--effect',
        'The existing archives stay available.',
        '--alternatives',
        'Remove after thirty days: less storage, less history. Keep indefinitely: more storage, complete history.',
        '--event-id',
        'morning-decision',
      ],
    })
    await hypnos({
      titan,
      args: [
        '--night',
        started.night.id,
        '--task',
        archive.id,
        '--result',
        'Waiting for the retention choice.',
        '--state',
        'open',
        '--proof',
        'https://example.invalid/archive-review',
        '--event-id',
        'morning-archive',
      ],
    })
    await workerLine({
      titan,
      key: 'archive',
      line: 'needs-you: Which retention period do you want?',
    })
    await hypnos({
      titan,
      args: [
        '--night',
        started.night.id,
        '--decision',
        'Keep the current guide format.',
        '--why',
        'The guide is already readable.',
        '--effect',
        'The published format stays the same.',
        '--alternatives',
        'Rewrite: additional review.',
        '--event-id',
        'root-a-decision',
      ],
    })
    await hypnos({
      titan: destination,
      args: [
        '--night',
        started.night.id,
        '--decision',
        'Keep the search order.',
        '--why',
        'The current order matches the guide.',
        '--effect',
        'Search stays familiar.',
        '--alternatives',
        'New order: another product choice.',
        '--event-id',
        'root-b-decision',
      ],
    })
    await hypnos({
      titan: destination,
      args: [
        '--night',
        started.night.id,
        '--result',
        'Review the remaining search note.',
        '--state',
        'open',
        '--proof',
        'https://example.invalid/search',
        '--event-id',
        'root-b-open',
      ],
    })
    await titan.owner({
      args: [
        'task',
        'move',
        guide.id,
        '--to-titan',
        destination.id,
      ],
    })
    const sourceSocket = await titan.page()
    const destinationSocket = await destination.page()
    const draft = ({ text }: { text: string }) => JSON.stringify({
      text,
      comments: [],
      edited: 100,
      id: crypto.randomUUID(),
    })
    await sourceSocket.send({
      name: 'draft',
      args: [
        '$titan',
        draft({ text: 'Keep this Titan draft A.' }),
      ],
    })
    await sourceSocket.send({
      name: 'draft',
      args: [
        archive.id,
        draft({ text: 'Keep this archive draft.' }),
      ],
    })
    await destinationSocket.send({
      name: 'draft',
      args: [
        '$titan',
        draft({ text: 'Keep this Titan draft B.' }),
      ],
    })
    await destinationSocket.send({
      name: 'draft',
      args: [
        guide.id,
        draft({ text: 'Keep this worker draft.' }),
      ],
    })
    clock.set({ at: '2030-12-28T07:30:00.000Z' })
    await hypnos({
      titan,
      args: ['--end'],
    })
    const readGate = {
      held: false,
      failOnce: false,
    }
    const heldReads: (() => void)[] = []
    const readIds = new Set<string>()
    const page = await openTitan({
      port: app.port(),
      titanId: titan.id,
      engine: 'chromium',
      reducedMotion: true,
      timezone: 'Asia/Tokyo',
      locale: 'en-GB',
      beforeLoad: async ({ page }) => {
        await page.clock.install({ time: new Date(WAKE) })
        await page.routeWebSocket(
          /\/ws(\?|$)/,
          socket => {
            const server = socket.connectToServer()
            socket.onMessage(message => {
              const request = JSON.parse(String(message))
              const read = request.name === 'hypnos' && request.args?.includes('--catch-up') && !request.args.includes('--opened')

              if (read) {
                readIds.add(request.id)
              }

              if (read && readGate.failOnce) {
                readGate.failOnce = false
                const args = [...request.args]
                args[args.indexOf('--night') + 1] = '00000000-0000-4000-8000-000000000000'
                server.send(JSON.stringify({
                  ...request,
                  args,
                }))
              } else {
                server.send(message)
              }
            })
            server.onMessage(message => {
              const received = JSON.parse(String(message))

              if (readGate.held && readIds.has(received.id) && [
                'receipt',
                'error',
              ].includes(received.type)) {
                heldReads.push(() => socket.send(message))
              } else {
                socket.send(message)
              }
            })
          },
        )
      },
    })
    const other = await openTitan({
      port: app.port(),
      titanId: titan.id,
      engine: 'chromium',
      reducedMotion: true,
      viewport: {
        width: 390,
        height: 844,
      },
      touch: true,
    })
    await waitForHypnosEntry({ page })
    await waitForHypnosEntry({ page: other })
    const moon = page.getByRole(
      'button',
      {
        name: 'Hypnos',
        exact: true,
      },
    )

    expect(await moon.getAttribute('data-state')).toBe('unread')
    await moon.click()
    const morning = page.getByRole(
      'dialog',
      {
        name: 'Morning catch-up',
        exact: true,
      },
    )
    await morning.waitFor()
    await morning.getByText(
      'Which retention period do you want?',
      { exact: true },
    ).waitFor()
    expect(await morning.getByRole(
      'tab',
      {
        name: 'Needs you 1',
        exact: true,
      },
    ).getAttribute('aria-selected')).toBe('true')
    expect(await morning.getByRole(
      'button',
      {
        name: 'Refresh',
        exact: true,
      },
    ).count()).toBe(0)
    expect(await morning.getByText(/No record from .* to .*, the computer may have slept/).count()).toBe(1)
    expect(await morning.getByText(/27 Dec|28 Dec/).count()).toBe(0)
    expect(await morning.getByText(/UTC/).count()).toBe(1)
    await captureTonight({
      page,
      scene: 'morning-needs-you',
    })
    await morning.getByRole(
      'tab',
      {
        name: 'Done 1',
        exact: true,
      },
    ).click()
    await morning.getByRole(
      'heading',
      {
        name: 'The field guide is ready to read.',
        exact: true,
      },
    ).waitFor()
    await captureTonight({
      page,
      scene: 'morning-done',
    })
    await until({
      what: 'the phone to see that the catch-up was opened',
      check: async () => (await other.getByRole(
        'button',
        {
          name: 'Hypnos',
          exact: true,
        },
      ).getAttribute('data-state')) === 'night',
    })
    await other.getByRole(
      'button',
      {
        name: 'Good morning',
        exact: true,
      },
    ).first()
      .click()
    const touchMorning = other.getByRole(
      'dialog',
      {
        name: 'Morning catch-up',
        exact: true,
      },
    )
    await touchMorning.getByRole(
      'button',
      {
        name: 'Comment',
        exact: true,
      },
    ).waitFor({ state: 'visible' })
    await touchMorning.getByRole(
      'button',
      {
        name: 'Close',
        exact: true,
      },
    ).click()
    await morning.getByRole(
      'tab',
      {
        name: 'Decisions 3',
        exact: true,
      },
    ).click()
    await morning.getByText(
      'Keep the current archive policy.',
      { exact: true },
    ).waitFor()
    await morning.getByText(
      'The existing archives stay available.',
      { exact: true },
    ).waitFor()
    const policy = morning.locator('article').filter({ hasText: 'Keep the current archive policy.' })
    await policy.getByText(
      '22:00 ·',
      { exact: true },
    ).waitFor()
    await policy.getByRole(
      'heading',
      {
        name: 'Keep the current archive policy.',
        exact: true,
      },
    ).waitFor()
    expect(await morning.getByText(/Decided alone/).count()).toBe(0)

    for (const width of [
      390,
      360,
    ]) {
      await page.setViewportSize({
        width,
        height: 844,
      })
      const tabFits = await morning.getByRole(
        'tab',
        {
          name: 'Open 2',
          exact: true,
        },
      ).evaluate(tab => {
        const windowBounds = tab.closest('dialog')!.getBoundingClientRect()
        const bounds = tab.getBoundingClientRect()

        return bounds.left >= windowBounds.left && bounds.right <= windowBounds.right
      })
      expect(tabFits).toBe(true)
    }

    await policy.getByText(/Remove after thirty days/).waitFor()
    expect(await morning.getByText(
      '@Titan',
      { exact: true },
    ).count()).toBe(0)
    const titanSource = morning.locator('article').filter({ hasText: 'Keep the search order.' })
      .getByRole(
        'button',
        {
          name: 'Artemis',
          exact: true,
        },
      )
    await titanSource.waitFor()
    expect(await titanSource.locator('svg').count()).toBe(1)
    await captureTonight({
      page,
      scene: 'morning-decisions',
    })
    await policy.getByText(
      'Rule',
      { exact: true },
    ).click()
    await policy.getByText(
      RULES,
      { exact: true },
    ).waitFor()
    await morning.getByRole(
      'textbox',
      {
        name: 'Search catch-up',
        exact: true,
      },
    ).fill('no matching decision')
    await morning.getByText(
      'No matching items',
      { exact: true },
    ).waitFor()
    await morning.getByRole(
      'textbox',
      {
        name: 'Search catch-up',
        exact: true,
      },
    ).fill('')
    await morning.getByRole(
      'tab',
      {
        name: 'Open 2',
        exact: true,
      },
    ).click()
    expect(await morning.getByText(
      'Keep the current guide format.',
      { exact: true },
    ).count()).toBe(0)
    await morning.getByRole(
      'tab',
      {
        name: 'Decisions 3',
        exact: true,
      },
    ).click()
    await morning.getByRole(
      'button',
      {
        name: 'Full log',
        exact: true,
      },
    ).click()
    await morning.getByText(/morning-decision/).waitFor()
    const savedJson = morning.locator('pre').filter({ hasText: 'morning-guide' })
    expect(await savedJson.innerText()).toContain('**Evidence** `guide`')

    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    await morning.getByRole(
      'button',
      {
        name: 'Catch-up',
        exact: true,
      },
    ).click()
    await morning.getByRole(
      'tab',
      {
        name: 'Needs you 1',
        exact: true,
      },
    ).click()
    await morning.getByText(
      'Which retention period do you want?',
      { exact: true },
    ).waitFor()
    await captureTonight({
      page,
      scene: 'morning-needs-you',
    })
    await morning.getByRole(
      'button',
      {
        name: 'Close',
        exact: true,
      },
    ).click()

    for (const {
      chosen,
      settled,
    } of [
        {
          chosen: undefined,
          settled: 'Decisions 3',
        },
        {
          chosen: 'Done 1',
          settled: 'Done 1',
        },
      ]) {
      const tab = ({ name }: { name: string }) => morning.getByRole(
        'tab',
        {
          name,
          exact: true,
        },
      )
      await morning.waitFor({ state: 'detached' })
      readGate.held = true
      await workerLine({
        titan,
        key: 'archive',
        line: 'note: The retention question is settled.',
      })
      await page.getByRole(
        'button',
        {
          name: 'Good morning',
          exact: true,
        },
      ).first()
        .click()
      await until({
        what: 'the reopened catch-up read to wait behind its cached copy',
        check: () => heldReads.length > 0,
      })
      await morning.getByText(
        'Which retention period do you want?',
        { exact: true },
      ).waitFor()
      expect(await tab({ name: 'Needs you 1' }).getAttribute('aria-selected')).toBe('true')

      if (chosen) {
        await tab({ name: chosen }).click()
      }

      readGate.held = false

      for (const release of heldReads.splice(0)) {
        release()
      }

      await tab({ name: 'Needs you 0' }).waitFor()
      expect(await tab({ name: settled }).getAttribute('aria-selected')).toBe('true')
      await workerLine({
        titan,
        key: 'archive',
        line: 'needs-you: Which retention period do you want?',
      })
      await tab({ name: 'Needs you 1' }).waitFor()
      expect(await tab({ name: settled }).getAttribute('aria-selected')).toBe('true')
      await morning.getByRole(
        'button',
        {
          name: 'Close',
          exact: true,
        },
      ).click()
    }

    await moon.click()
    await until({
      what: 'the next saved night to start after the read catch-up',
      check: async () => {
        const current = await hypnos({ titan })

        return !!current.night && current.night.id !== started.night.id
      },
    })
    await moon.click()
    const tonight = page.getByRole(
      'dialog',
      {
        name: 'Tonight',
        exact: true,
      },
    )
    await tonight.getByRole(
      'button',
      {
        name: 'Good morning',
        exact: true,
      },
    ).click()
    await morning.waitFor()
    await morning.getByRole(
      'button',
      {
        name: 'Close',
        exact: true,
      },
    ).click()
    const milestones = page.getByRole(
      'button',
      {
        name: 'Good morning',
        exact: true,
      },
    )
    await until({
      what: 'the first historical Good morning milestone',
      check: async () => await milestones.count() >= 2,
    })
    await milestones.first().click()
    await morning.waitFor()
    await morning.getByRole(
      'tab',
      {
        name: 'Done 1',
        exact: true,
      },
    ).click()
    await morning.getByText(
      'The field guide is ready to read.',
      { exact: true },
    ).waitFor()
    await morning.getByRole(
      'button',
      {
        name: 'Comment',
        exact: true,
      },
    ).click()
    await page.getByRole(
      'textbox',
      {
        name: 'Message worker',
        exact: true,
      },
    ).waitFor()
    await until({
      what: 'the night item quote in the existing task composer',
      check: async () => (await page.getByRole(
        'textbox',
        {
          name: 'Message worker',
          exact: true,
        },
      ).innerText()).includes(started.night.id),
    })
    expect(page.url()).toContain(`/titan/${destination.id}/`)
    const workerComposer = page.getByRole(
      'textbox',
      {
        name: 'Message worker',
        exact: true,
      },
    )
    expect(await workerComposer.innerText()).toContain('Keep this worker draft.')
    await until({
      what: 'the moved task quote to use the destination shared draft',
      check: () => {
        const saved = readDrafts({ titanId: destination.id })[guide.id]

        return saved?.text.includes(started.night.id)
      },
    })
    const workerTextBeforeFailure = await workerComposer.innerText()
    await destination.owner({
      args: [
        'view',
        'set',
        '--json',
        JSON.stringify({ workspace: { chatCollapsed: true } }),
      ],
    })
    await page.goto(`http://127.0.0.1:${app.port()}/titan/${titan.id}/`)
    const historical = page.getByRole(
      'button',
      {
        name: 'Good morning',
        exact: true,
      },
    )
    await historical.first().click()
    const reopened = page.getByRole(
      'dialog',
      {
        name: 'Morning catch-up',
        exact: true,
      },
    )
    await reopened.getByRole(
      'tab',
      {
        name: 'Decisions 3',
        exact: true,
      },
    ).click()
    await reopened.locator('article').filter({ hasText: 'Keep the search order.' })
      .getByRole(
        'button',
        {
          name: 'Comment',
          exact: true,
        },
      )
      .click()
    const titanComposer = page.getByRole(
      'textbox',
      {
        name: 'Reply to Titan',
        exact: true,
      },
    )
    await titanComposer.waitFor({ state: 'visible' })
    await until({
      what: 'Titan B quote to append to its shared draft',
      check: async () => (await titanComposer.innerText()).includes('Keep the search order.'),
    })
    expect(page.url()).toContain(`/titan/${destination.id}/`)
    expect(await titanComposer.innerText()).toContain('Keep this Titan draft B.')
    expect(readDrafts({ titanId: titan.id })['$titan']?.text).toBe('Keep this Titan draft A.')
    const taskDraftBeforeFailure = readDrafts({ titanId: destination.id })[guide.id]?.text
    await page.goto(`http://127.0.0.1:${app.port()}/titan/${titan.id}/`)
    await page.getByRole(
      'button',
      {
        name: 'Good morning',
        exact: true,
      },
    ).first()
      .click()
    await reopened.getByRole(
      'tab',
      {
        name: 'Done 1',
        exact: true,
      },
    ).click()
    readGate.held = true
    await destination.owner({
      args: [
        'task',
        'move',
        guide.id,
        '--to-titan',
        titan.id,
      ],
    })
    await page.locator(`[data-titan-workspace="${titan.id}"] .card[data-task="${guide.id}"]`).waitFor()
    await page.locator(`[data-titan-workspace="${destination.id}"] .card[data-task="${guide.id}"]`).waitFor({ state: 'detached' })
    await until({
      what: 'a held catch-up read reply',
      check: () => heldReads.length > 0,
    })
    await reopened.getByRole(
      'button',
      {
        name: 'Comment',
        exact: true,
      },
    ).click()
    await page.getByText(
      'Task unavailable in this Titan',
      { exact: true },
    ).waitFor()
    readGate.held = false

    for (const release of heldReads.splice(0)) {
      release()
    }

    await titan.owner({
      args: [
        'task',
        'move',
        guide.id,
        '--to-titan',
        destination.id,
      ],
    })
    await page.locator(`[data-task="${guide.id}"] .card-open`).click()
    await page.getByRole(
      'tab',
      {
        name: 'Chat',
        exact: true,
      },
    ).click()
    await workerComposer.waitFor({ state: 'visible' })
    expect(await workerComposer.innerText()).toBe(workerTextBeforeFailure)
    expect(readDrafts({ titanId: destination.id })[guide.id]?.text).toBe(taskDraftBeforeFailure)
    await page.goto(`http://127.0.0.1:${app.port()}/titan/${titan.id}/`)
    await page.getByRole(
      'button',
      {
        name: 'Good morning',
        exact: true,
      },
    ).first()
      .click()
    await reopened.getByRole(
      'tab',
      {
        name: 'Done 1',
        exact: true,
      },
    ).click()
    await hypnos({
      titan,
      args: [
        '--night',
        started.night.id,
        '--task',
        guide.id,
        '--result',
        'The appendix is ready too.',
        '--state',
        'done',
        '--proof',
        'https://example.invalid/appendix',
        '--event-id',
        'morning-live-result',
      ],
    })
    await reopened.getByRole(
      'heading',
      {
        name: 'The appendix is ready too.',
        exact: true,
      },
    ).waitFor()
    expect(await reopened.getByRole(
      'tab',
      {
        name: 'Done 1',
        exact: true,
      },
    ).getAttribute('aria-selected')).toBe('true')
    readGate.failOnce = true
    await hypnos({
      titan,
      args: [
        '--night',
        started.night.id,
        '--task',
        guide.id,
        '--result',
        'The index is ready too.',
        '--state',
        'done',
        '--proof',
        'https://example.invalid/index',
        '--event-id',
        'morning-read-retry',
      ],
    })
    await reopened.getByRole('alert').waitFor()
    await reopened.getByRole(
      'button',
      {
        name: 'Try again',
        exact: true,
      },
    ).click()
    await reopened.getByRole(
      'heading',
      {
        name: 'The index is ready too.',
        exact: true,
      },
    ).waitFor()
    await reopened.getByRole('alert').waitFor({ state: 'hidden' })
    await reopened.getByRole(
      'tab',
      {
        name: 'Decisions 3',
        exact: true,
      },
    ).click()
    const settingsFile = join(
      othrysHome(),
      'settings.json',
    )
    const settings = JSON.parse(readFileSync(
      settingsFile,
      'utf8',
    ))
    settings.titans[destination.id].name = 'Athena'
    settings.titans[destination.id].icon = 'athena'
    writeFileSync(
      settingsFile,
      `${JSON.stringify(settings)}\n`,
    )
    const renamed = reopened.locator('article').filter({ hasText: 'Keep the search order.' })
      .getByRole(
        'button',
        {
          name: 'Athena',
          exact: true,
        },
      )
    await renamed.waitFor()
    expect(await renamed.locator('svg').getAttribute('data-icon')).toBe('athena')
    await reopened.getByRole(
      'tab',
      {
        name: 'Needs you 1',
        exact: true,
      },
    ).click()
    await reopened.locator('article').filter({ hasText: 'Which retention period do you want?' })
      .getByRole(
        'button',
        {
          name: 'Comment',
          exact: true,
        },
      )
      .click()
    await workerComposer.waitFor({ state: 'visible' })
    await until({
      what: 'the open question to be quoted into the existing task draft',
      check: () => readDrafts({ titanId: titan.id })[archive.id]?.text.includes('Which retention period do you want?'),
    })
    const archiveText = await workerComposer.innerText()
    expect(archiveText).toContain('Which retention period do you want?')
    expect(archiveText).toContain('Keep this archive draft.')
    expect(archiveText).not.toContain('Waiting for the retention choice.')
    expect(page.url()).toContain(`/titan/${titan.id}/`)
    await destination.owner({
      args: [
        'polis',
        '--new',
        '--name',
        'workshop-elsewhere',
        '--accounts',
        'claude:test,codex:test',
      ],
    })
    await destination.owner({
      args: [
        'titan',
        'set',
        '--polis',
        'workshop-elsewhere',
      ],
    })
    await destination.owner({
      args: [
        'view',
        'set',
        '--json',
        JSON.stringify({ workspace: { chatCollapsed: false } }),
      ],
    })
    expect((await hypnos({ titan: destination })).polis).toBe('workshop-elsewhere')
    const moved = await openTitan({
      port: app.port(),
      titanId: destination.id,
      engine: 'chromium',
      reducedMotion: true,
    })
    await waitForHypnosEntry({ page: moved })
    await moved.locator(`[data-titan-workspace="${destination.id}"]`).getByRole(
      'button',
      {
        name: 'Good morning',
        exact: true,
      },
    )
      .first()
      .click()
    const movedMorning = moved.getByRole(
      'dialog',
      {
        name: 'Morning catch-up',
        exact: true,
      },
    )
    await movedMorning.getByRole(
      'heading',
      {
        name: 'workshop-morning',
        exact: true,
      },
    ).waitFor()
    expect(await movedMorning.getByText(
      'workshop-elsewhere',
      { exact: true },
    ).count()).toBe(0)
  },
)

test(
  'an open Tonight advances across midnight and accepts a fresh clock after a backward correction',
  async () => {
    const clock = computerClock()
    const titan = await workspace({ name: 'workshop-midnight' })
    await hypnos({
      titan,
      args: [
        '--rules',
        RULES,
      ],
    })
    clock.set({ at: '2030-12-27T23:59:00.000Z' })
    await hypnos({
      titan,
      args: [
        '--start',
        '--wake-at',
        WAKE,
      ],
    })
    onTestFinished(async () => {
      await hypnos({
        titan,
        args: ['--end'],
      })
    })
    const page = await openTitan({
      port: app.port(),
      titanId: titan.id,
      engine: 'chromium',
      reducedMotion: true,
    })
    await page.clock.install()
    await waitForHypnosEntry({ page })
    await page.getByRole(
      'button',
      {
        name: 'Hypnos',
        exact: true,
      },
    ).click()
    const tonight = page.getByRole(
      'dialog',
      {
        name: 'Tonight',
        exact: true,
      },
    )
    await tonight.getByText(
      'tomorrow · UTC',
      { exact: true },
    ).waitFor()
    clock.set({ at: '2030-12-28T00:00:01.000Z' })
    await page.clock.fastForward(61_000)
    const today = tonight.getByText(
      'today · UTC',
      { exact: true },
    )
    await today.waitFor()
    await tonight.getByRole(
      'button',
      {
        name: 'Close',
        exact: true,
      },
    ).click()
    await tonight.waitFor({ state: 'detached' })
    await page.getByRole(
      'button',
      {
        name: 'Hypnos',
        exact: true,
      },
    ).click()
    await today.waitFor()
    const otherDevice = await titan.page()
    await otherDevice.send({
      name: 'draft',
      args: [
        '$titan',
        JSON.stringify({
          text: 'A draft from another device.',
          comments: [],
          edited: 100,
          id: crypto.randomUUID(),
        }),
      ],
    })
    const composer = page.locator(`[data-titan-workspace="${titan.id}"] .titan-chat .composer-text`)
    await until({
      what: 'the unrelated home update to reach the page',
      check: async () => (await composer.innerText()).includes('A draft from another device.'),
    })
    expect(await today.count()).toBe(1)
    clock.set({ at: '2030-12-27T23:58:00.000Z' })
    await tonight.getByRole(
      'button',
      {
        name: 'Close',
        exact: true,
      },
    ).click()
    await tonight.waitFor({ state: 'detached' })
    await page.getByRole(
      'button',
      {
        name: 'Hypnos',
        exact: true,
      },
    ).click()
    await tonight.getByText(
      'tomorrow · UTC',
      { exact: true },
    ).waitFor()
  },
)

test(
  'Good morning stays unacknowledged through a delayed end and exposes a failed opened receipt before retry',
  async () => {
    const clock = computerClock()
    const titan = await workspace({ name: 'workshop-morning-delivery' })
    await hypnos({
      titan,
      args: [
        '--rules',
        RULES,
      ],
    })
    const started = await hypnos({
      titan,
      args: [
        '--start',
        '--wake-at',
        WAKE,
      ],
    })
    onTestFinished(async () => {
      await hypnos({
        titan,
        args: ['--end'],
      })
    })
    const ends: (() => void)[] = []
    let changeStartZone = false
    const page = await openTitan({
      port: app.port(),
      titanId: titan.id,
      engine: 'chromium',
      reducedMotion: true,
      timezone: 'UTC',
      locale: 'en-GB',
      beforeLoad: ({ page }) => page.routeWebSocket(
        /\/ws(\?|$)/,
        socket => {
          const server = socket.connectToServer()
          socket.onMessage(message => {
            const sent = JSON.parse(String(message)) as {
              name?: string
              args?: string[]
            }

            if (sent.name === 'hypnos' && sent.args?.includes('--end')) {
              ends.push(() => server.send(message))

              return
            }

            if (changeStartZone && sent.name === 'hypnos' && sent.args?.includes('--start')) {
              const args = [...sent.args]
              args[args.indexOf('--wake-zone') + 1] = 'Pacific/Auckland'
              server.send(JSON.stringify({
                ...sent,
                args,
              }))

              return
            }

            server.send(message)
          })
        },
      ),
    })
    await waitForHypnosEntry({ page })
    await page.getByRole(
      'button',
      {
        name: 'Hypnos',
        exact: true,
      },
    ).click()
    await page.getByRole(
      'dialog',
      {
        name: 'Tonight',
        exact: true,
      },
    ).getByRole(
      'button',
      {
        name: 'Good morning',
        exact: true,
      },
    )
      .click()
    const morning = page.getByRole(
      'dialog',
      {
        name: 'Morning catch-up',
        exact: true,
      },
    )
    await morning.waitFor()
    await morning.getByText(
      'Waking…',
      { exact: true },
    ).waitFor()
    const active = await hypnos({
      titan,
      args: [
        '--catch-up',
        '--night',
        started.night.id,
      ],
    })
    expect(active.openedAt).toBeNull()
    expect(active.details.endedAt).toBeUndefined()
    const receipt = join(
      othrysHome(),
      'hypnos',
      started.night.folder,
      'catch-up.json',
    )
    mkdirSync(receipt)
    onTestFinished(() => rmSync(
      receipt,
      {
        recursive: true,
        force: true,
      },
    ))
    clock.set({ at: '2030-12-27T23:00:00.000Z' })
    const release = await until({
      what: 'the native end to wait at the actual network boundary',
      check: () => ends[0],
    })
    release()
    await morning.getByRole('alert').waitFor()
    expect((await hypnos({
      titan,
      args: [
        '--catch-up',
        '--night',
        started.night.id,
      ],
    })).openedAt).toBeNull()
    rmSync(
      receipt,
      { recursive: true },
    )
    await morning.getByRole(
      'button',
      {
        name: 'Try again',
        exact: true,
      },
    ).click()
    await until({
      what: 'the confirmed completed catch-up to be marked opened',
      check: async () => !!(await hypnos({
        titan,
        args: [
          '--catch-up',
          '--night',
          started.night.id,
        ],
      })).openedAt,
    })
    await morning.getByText(
      'Waking…',
      { exact: true },
    ).waitFor({ state: 'hidden' })
    await morning.getByRole('alert').waitFor({ state: 'hidden' })
    await morning.getByText(
      'Nothing needs you',
      { exact: true },
    ).waitFor()
    expect(await morning.getByText(/UTC/).count()).toBe(0)
    await captureTonight({
      page,
      scene: 'morning-empty',
    })
    await page.setViewportSize({
      width: 1440,
      height: 900,
    })
    await morning.getByRole(
      'button',
      {
        name: 'Close',
        exact: true,
      },
    ).click()
    changeStartZone = true
    await page.getByRole(
      'button',
      {
        name: 'Hypnos',
        exact: true,
      },
    ).click()
    const tonight = page.getByRole(
      'dialog',
      {
        name: 'Tonight',
        exact: true,
      },
    )
    await tonight.getByText(/The computer timezone is now UTC/).waitFor()
    await tonight.getByRole(
      'button',
      {
        name: 'Close',
        exact: true,
      },
    ).click()
    await page.locator(`[data-titan-workspace="${titan.id}"]`).getByRole(
      'button',
      {
        name: 'Good morning',
        exact: true,
      },
    )
      .first()
      .click()
    await morning.getByText(
      'Nothing needs you',
      { exact: true },
    ).waitFor()
    await morning.getByText(/The computer timezone is now UTC/).waitFor({ state: 'detached' })
    await morning.getByRole(
      'button',
      {
        name: 'Write to Poseidon',
        exact: true,
      },
    ).click()
    await until({
      what: 'the whole night to be quoted into the selected Titan’s shared draft',
      check: () => readDrafts({ titanId: titan.id })['$titan']?.text.includes(`Hypnos night ${started.night.id}`),
    })
    await morning.waitFor({ state: 'detached' })
  },
)
