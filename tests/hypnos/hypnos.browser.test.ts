// Runs for: apps/server/hypnos, apps/server/app, apps/server/connection, apps/server/cli/commands/hypnos.ts, apps/web/src/hypnos, apps/web/src/chat, apps/web/src/app, apps/web/src/connection
import { beforeAll, expect, test } from 'vitest'
import { fakeInhibitor } from '../setup/fake-inhibitor.ts'
import { startOthrys, until, type Othrys } from '../setup/othrys.ts'
import { openTitan, placeWindow } from '../setup/browser/page.ts'

let app: Othrys
beforeAll(async () => {
  app = await startOthrys({ hypnosKeepAwake: fakeInhibitor().options })
})

test(
  'the moon starts global Away, the native composer keeps its editor and messages do not end it',
  async () => {
    const titan = await app.titan()
    await titan.startTask({ key: 'guide' })
    await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--title',
        'Quiet waiting task',
        '--key',
        'quiet',
      ],
    })
    const work = app.claude.plan({
      titan: titan.id,
      text: 'Keep the guide running',
      reply: 'Guide checked.',
      hold: true,
    })

    try {
      await titan.owner({
        args: [
          'reply',
          'guide',
          '--text',
          'Keep the guide running',
        ],
      })
      const page = await openTitan({
        port: app.port(),
        titanId: titan.id,
        reducedMotion: true,
      })
      await page.getByRole(
        'button',
        {
          name: 'Hypnos',
          exact: true,
        },
      ).click()
      const sky = page.getByRole(
        'region',
        {
          name: 'Hypnos',
          exact: true,
        },
      )
      await sky.waitFor()
      await sky.getByRole(
        'button',
        { name: /Open task Task guide/ },
      ).waitFor()
      expect(await sky.getByRole(
        'button',
        { name: /Quiet waiting task/ },
      ).count()).toBe(0)
      const active = await titan.owner({ args: ['hypnos'] })
      expect(active.active).toBe(true)
      await page.locator('[data-hypnos-composer] .hypnos-composer-trigger').click()
      const field = page.locator('[data-hypnos-composer] .composer-text')
      await field.fill('A thought while away')
      const original = await field.elementHandle()
      await page.getByRole(
        'button',
        {
          name: 'Close composer',
          exact: true,
        },
      ).click()
      await sky.getByRole(
        'button',
        { name: /Open task Task guide/ },
      ).click()
      await sky.waitFor({ state: 'hidden' })
      expect(await original!.evaluate(element => element.isConnected)).toBe(true)
      expect((await titan.owner({ args: ['hypnos'] })).active).toBe(true)
      await page.getByRole(
        'button',
        {
          name: 'Open Hypnos',
          exact: true,
        },
      ).click()
      await sky.waitFor()
      await page.locator('[data-hypnos-composer] .hypnos-composer-trigger').click()
      expect(await field.evaluate(
        (
          element,
          before,
        ) => element === before,
        original,
      )).toBe(true)
      expect(await field.innerText()).toBe('A thought while away')
      await field.press('Enter')
      await until({
        what: 'the normal Titan delivery',
        check: () => app.claude.sessions.some(session => session.env.OTHRYS_ACTOR === 'titan'
          && session.env.OTHRYS_TITAN === titan.id && session.received.some(text => text.includes('A thought while away'))),
      })
      expect((await titan.owner({ args: ['hypnos'] })).period.id).toBe(active.period.id)
      await page.getByRole(
        'button',
        {
          name: 'I’m back',
          exact: true,
        },
      ).click()
      await sky.waitFor({ state: 'hidden' })
      await until({
        what: 'the confirmed global end',
        check: async () => !(await titan.owner({ args: ['hypnos'] })).active,
      })
      expect(await original!.evaluate(element => element.isConnected)).toBe(true)
      expect(await page.locator('html').getAttribute('data-hypnos-sky')).toBe(null)
    } finally {
      work.release()
      await titan.owner({
        args: [
          'hypnos',
          '--end',
        ],
      })
    }
  },
)

test(
  'the sky fits phone and desktop, follows local solar time and stops its minute clock while hidden',
  async () => {
    const titan = await app.titan()
    await titan.owner({
      args: [
        'hypnos',
        '--start',
      ],
    })
    const page = await openTitan({
      port: app.port(),
      titanId: titan.id,
      viewport: {
        width: 390,
        height: 844,
      },
      touch: true,
      beforeLoad: async ({ page }) => {
        await page.clock.install({ time: new Date('2030-06-21T12:00:00Z') })
      },
    })
    const sky = page.getByRole(
      'region',
      {
        name: 'Hypnos',
        exact: true,
      },
    )
    await sky.waitFor()

    for (const width of [
      390,
      1440,
    ]) {
      await page.setViewportSize({
        width,
        height: 900,
      })

      for (const colorScheme of [
        'light',
        'dark',
      ] as const) {
        await page.emulateMedia({ colorScheme })
        const fits = await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)
        expect(fits).toBe(true)
        const empty = sky.getByText(
          'Nothing is running',
          { exact: true },
        )
        expect(await empty.isVisible()).toBe(true)
      }
    }

    const body = sky.locator('.hypnos-celestial')
    const first = await body.getAttribute('style')
    await placeWindow({
      page,
      visible: false,
      front: false,
    })
    await page.clock.runFor(120_000)
    expect(await body.getAttribute('style')).toBe(first)
    await placeWindow({
      page,
      visible: true,
      front: true,
    })
    await until({
      what: 'the sky to catch up on return',
      check: async () => await body.getAttribute('style') !== first,
    })
    await page.emulateMedia({ reducedMotion: 'reduce' })
    const still = await body.getAttribute('style')
    await page.clock.runFor(120_000)
    expect(await body.getAttribute('style')).toBe(still)
    expect(await sky.evaluate(element => element.getAnimations({ subtree: true }).filter(animation => animation.playState === 'running').length)).toBe(0)
    await titan.owner({
      args: [
        'hypnos',
        '--end',
      ],
    })
  },
)
