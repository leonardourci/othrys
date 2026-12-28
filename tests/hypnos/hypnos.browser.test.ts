// Runs for: apps/server/hypnos, apps/server/memory, apps/server/machines, apps/server/connection, apps/server/app, apps/web/src/hypnos, apps/web/src/app, apps/web/src/connection, apps/web/src/machines
import { mkdirSync, readFileSync } from 'node:fs'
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
    })
    await page.getByRole(
      'button',
      {
        name: 'Settings',
        exact: true,
      },
    ).waitFor()
    expect(await page.getByRole(
      'button',
      {
        name: 'Hypnos',
        exact: true,
      },
    ).count()).toBe(1)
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
      'Idle sleep prevented',
      { exact: true },
    ).waitFor()
    await window.getByText(
      'Held until 07:30',
      { exact: true },
    ).waitFor()
    const originalSize = await window.boundingBox()
    expect(originalSize).not.toBeNull()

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
            `tonight-${width}-${colorScheme}.png`,
          ),
        })
        const fits = await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)
        expect(fits).toBe(true)
      }
    }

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
    await window.getByRole(
      'textbox',
      {
        name: 'Wake date',
        exact: true,
      },
    ).fill('2030-12-26')
    await window.getByRole(
      'textbox',
      {
        name: 'Wake date',
        exact: true,
      },
    ).press('Enter')
    await window.getByRole('alert').waitFor()
    expect((await hypnos({ titan })).night.wakeAt).toBe('2030-12-28T08:45:00.000Z')
    await window.getByRole(
      'textbox',
      {
        name: 'Wake date',
        exact: true,
      },
    ).fill('2030-12-28')
    await window.getByRole(
      'textbox',
      {
        name: 'Wake date',
        exact: true,
      },
    ).press('Enter')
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
    await page.getByRole(
      'button',
      {
        name: 'Settings',
        exact: true,
      },
    ).waitFor()
    expect(await page.getByRole(
      'button',
      {
        name: 'Hypnos',
        exact: true,
      },
    ).count()).toBe(1)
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
    })
    await page.getByRole(
      'button',
      {
        name: 'Settings',
        exact: true,
      },
    ).waitFor()
    expect(await page.getByRole(
      'button',
      {
        name: 'Hypnos',
        exact: true,
      },
    ).count()).toBe(1)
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
        name: 'Start Hypnos',
        exact: true,
      },
    ).isEnabled()).toBe(false)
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
    await window.getByRole(
      'textbox',
      {
        name: 'Wake date',
        exact: true,
      },
    ).fill('2030-12-28')
    await window.getByRole(
      'textbox',
      {
        name: 'Wake time',
        exact: true,
      },
    ).fill('07:30')
    await window.getByRole(
      'button',
      {
        name: 'Start Hypnos',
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
  },
)
