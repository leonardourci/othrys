// Runs for: apps/server/accounts, apps/web/src/accounts, apps/web/src/agents, apps/web/src/chat, apps/web/src/settings, apps/web/src/tasks
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeAll, expect, test } from 'vitest'
import { startOthrys, until, type Othrys } from '../setup/othrys.ts'
import { editSettings } from '../setup/settings-file.ts'
import { openTitan } from '../setup/browser/page.ts'

const FULL_TIME = /^\w+day, \w{3} \d{1,2}, \d{4}, \d{1,2}:\d{2}\s[AP]M, São Paulo$/

let app: Othrys
beforeAll(async () => {
  app = await startOthrys()
})
afterEach(async () => {
  await app.restart({
    whileStopped: async () => {
      rmSync(
        join(
          process.env.OTHRYS_HOME!,
          'accounts.json',
        ),
        { force: true },
      )
      editSettings({
        change: ({ document }) => {
          document.global.quotaWarningPercent = 10
        },
      })
    },
  })
})

test.each([
  { width: 1440 },
  { width: 390 },
])(
  'quota waits and the shared warning slider remain usable at width $width',
  async ({ width }) => {
    const titan = await app.titan()
    const page = await openTitan({
      port: app.port(),
      titanId: titan.id,
      viewport: {
        width,
        height: 900,
      },
      touch: width === 390,
      timezone: 'America/Sao_Paulo',
      reducedMotion: true,
      beforeLoad: async ({ page }) => {
        await page.clock.setFixedTime(new Date('2098-12-31T15:00:00Z'))
      },
    })
    app.claude.plan({
      titan: titan.id,
      match: ({ text }) => text.includes('Wait on synthetic quota'),
      hold: true,
      quota: {
        status: 'rejected',
        rateLimitType: 'seven_day',
        resetsAt: Date.parse('2099-01-01T21:00:00Z') / 1000,
      },
    })
    const created = await titan.owner({
      args: [
        'task',
        'create',
        '--harness',
        'claude',
        '--title',
        'Quota worker',
        '--key',
        'quota-worker',
        '--brief',
        'Wait on synthetic quota',
        '--folder',
        titan.folder({ name: 'quota-worker' }),
      ],
    })
    const card = page.locator(`[data-task="${created.card.id}"]`)
    const chat = page.locator(`[data-titan-workspace="${titan.id}"] .titan-chat`)
    await expect.poll(() => card.locator('.agent-activity').textContent()).toBe('Waiting · claude:test, Jan 1')
    expect(await chat.getByText(/claude:test refused the last try/).count()).toBe(0)
    app.claude.plan({
      titan: titan.id,
      match: ({ text }) => text.includes('Keep this message while quota waits'),
      hold: true,
      quota: {
        status: 'rejected',
        rateLimitType: 'seven_day',
        resetsAt: Date.parse('2099-01-01T21:00:00Z') / 1000,
      },
    })
    await titan.owner({
      args: [
        'send',
        '--text',
        'Keep this message while quota waits',
      ],
    })
    const notice = chat.getByRole(
      'separator',
      { name: /claude:test refused the last try, its week is used up \(resets Thursday 6:00 PM\) · Titan and 1 worker use it\. .+switch my agent below/ },
    )

    await notice.waitFor({ state: 'visible' })

    await chat.getByText(/^Waiting · claude:test refused the last try, its week is used up \(resets Thursday 6:00 PM\) · trying again by itself$/).waitFor()
    const users = notice.getByText(
      'Titan and 1 worker use it',
      { exact: true },
    )

    if (width === 390) {
      await users.tap()
      await notice.getByText(
        'Quota worker',
        { exact: true },
      ).waitFor()
    } else {
      await users.hover()
      await page.getByRole('tooltip').filter({ hasText: 'Quota worker' })
        .waitFor()
    }

    const time = notice.locator('time')
    expect(await time.textContent()).toMatch(/^\d{1,2}:\d{2}\s[AP]M$/)

    if (width === 390) {
      await time.tap()
      await notice.getByText(FULL_TIME).waitFor()
    } else {
      await time.focus()
      await page.getByRole('tooltip').filter({ hasText: FULL_TIME })
        .waitFor()
      await time.hover()
      await page.getByRole('tooltip').filter({ hasText: FULL_TIME })
        .waitFor()
    }

    await chat.getByText(
      'Keep this message while quota waits',
      { exact: true },
    ).waitFor()
    expect(await notice.count()).toBe(1)
    await page.clock.setFixedTime(new Date('2099-01-01T15:00:00Z'))
    await page.reload()
    await chat.getByRole(
      'separator',
      { name: /\(resets 6:00 PM\)/ },
    ).waitFor()
    expect(await chat.getByText(/^queued$/i).count()).toBe(0)
    expect(await chat.getByText(
      'Not sent',
      { exact: true },
    ).count()).toBe(0)
    expect(await chat.getByText(/Your message is queued/).count()).toBe(0)
    expect(await chat.getByRole(
      'button',
      {
        name: 'Switch account',
        exact: true,
      },
    ).count()).toBe(0)
    await page.goto(`http://127.0.0.1:${app.port()}/settings/accounts/`)
    const slider = page.getByRole(
      'slider',
      {
        name: 'Percent remaining',
        exact: true,
      },
    )
    await slider.waitFor({ state: 'visible' })
    expect(await slider.getAttribute('min')).toBe('0')
    expect(await slider.getAttribute('max')).toBe('30')
    expect(await slider.inputValue()).toBe('10')
    await slider.press('Home')
    await until({
      what: 'the shared quota warning to turn off',
      check: () => app.home().settings.settings.quotaWarningPercent === 0,
    })
    await page.reload()
    await slider.waitFor({ state: 'visible' })
    expect(await slider.inputValue()).toBe('0')
  },
)
