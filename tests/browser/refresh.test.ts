// Runs for: apps/server/usage, apps/server/workers, apps/web/src/accounts, apps/web/src/agents, apps/web/src/settings
import { readFileSync, writeFileSync, rmSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { beforeAll, expect, onTestFinished, test } from 'vitest'
import { startOthrys, until, type Othrys } from '../setup/othrys.ts'
import { openTitan } from './page.ts'

let othrys: Othrys
beforeAll(async () => {
  othrys = await startOthrys()
})

test(
  'account usage refresh spins through a held provider read and stops after success or failure, respecting reduced motion',
  async () => {
    const titan = await othrys.titan()
    await titan.startTask({
      key: 'refresh-spinner',
      harness: 'claude',
    })
    const card = await titan.task({ key: 'refresh-spinner' })
    await titan.owner({
      args: [
        'titan',
        'usage',
        'refresh',
        '--task',
        card.id,
      ],
    })
    const root = process.env.TMPDIR!
    const quota = join(
      root,
      'othrys-run/bin/quota-axi',
    )
    const original = readFileSync(
      quota,
      'utf8',
    )
    const hold = join(
      root,
      'usage-refresh.hold',
    )
    const entered = join(
      root,
      'usage-refresh.entered',
    )
    const fail = join(
      root,
      'usage-refresh.fail',
    )
    writeFileSync(
      quota,
      `#!/usr/bin/env node
const gateFs = require('node:fs')
const gateHold = ${JSON.stringify(hold)}
if (process.argv.includes('--max-age') && gateFs.existsSync(gateHold)) {
  gateFs.writeFileSync(${JSON.stringify(entered)}, '')
  const gateEnd = Date.now() + 10000
  const gateSleep = new Int32Array(new SharedArrayBuffer(4))
  while (gateFs.existsSync(gateHold) && Date.now() < gateEnd) Atomics.wait(gateSleep, 0, 0, 10)
  if (gateFs.existsSync(${JSON.stringify(fail)})) process.exit(1)
}
${original.replace(
  /^#![^\n]*\n/,
  '',
)}`,
    )
    onTestFinished(() => {
      rmSync(
        hold,
        { force: true },
      )
      rmSync(
        fail,
        { force: true },
      )
      writeFileSync(
        quota,
        original,
      )
    })
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      engine: 'chromium',
    })
    const task = page.locator('[data-task]').filter({ hasText: 'Task refresh-spinner' })
    await task.locator('.card-agent').hover()
    const dialog = page.getByRole(
      'dialog',
      {
        name: 'Agent details',
        exact: true,
      },
    )
    await dialog.waitFor()
    const refresh = dialog.getByRole(
      'button',
      {
        name: 'Refresh plan limits',
        exact: true,
      },
    )

    for (const failed of [
      false,
      true,
    ]) {
      rmSync(
        entered,
        { force: true },
      )
      writeFileSync(
        hold,
        '',
      )

      if (failed) {
        writeFileSync(
          fail,
          '',
        )
      }

      await refresh.click()
      await until({
        what: 'held account usage read',
        check: () => existsSync(entered),
      })

      try {
        expect(await refresh.getAttribute('aria-busy')).toBe('true')
        expect(await refresh.locator('svg').evaluate(icon => getComputedStyle(icon).animationName)).not.toBe('none')
        await page.emulateMedia({ reducedMotion: 'reduce' })
        expect(await refresh.locator('svg').evaluate(icon => getComputedStyle(icon).animationName)).toBe('none')
      } finally {
        rmSync(
          hold,
          { force: true },
        )
      }

      await expect.poll(() => refresh.getAttribute('aria-busy')).toBe('false')
      expect(await refresh.locator('svg').evaluate(icon => getComputedStyle(icon).animationName)).toBe('none')
      await page.emulateMedia({ reducedMotion: 'no-preference' })
      rmSync(
        fail,
        { force: true },
      )
    }
  },
)
