// Runs for: apps/desktop, apps/mobile, apps/server/setup, apps/web/src/shell, scripts/desktop
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { startDesktop } from '#setup/desktop.ts'
import { serviceFile } from '#setup/service.ts'
import { startOthrys } from '../setup/othrys.ts'

test(
  'the Mac app attaches without installing when a healthy home no longer has its default Titan',
  async () => {
    const app = await startOthrys()
    const other = await app.titan({ id: 'another' })
    await other.owner({
      args: [
        'titan',
        'remove',
        'default',
      ],
    })
    const result = await startDesktop({
      platform: 'darwin',
      node: '/not-used',
      cli: '/not-used',
    })
    expect(result.url).toContain('/titan/another/')
    expect(result.installed).toBe(false)
    expect(result.owned).toBe(false)
    expect(existsSync(serviceFile({ platform: 'darwin' }).path)).toBe(false)
    expect(existsSync(join(
      homedir(),
      '.local/bin/othrys',
    ))).toBe(false)
    const page = await other.page()

    try {
      const checked = await page.send({
        name: 'setup',
        args: ['check'],
      })
      expect(checked).toMatchObject({
        type: 'receipt',
        missing: expect.any(Array),
      })
      const refused = await page.send({
        name: 'setup',
        args: [
          'hooks',
          '--harness',
          'claude',
          '--allow-custom-home',
          '--preview',
        ],
      })
      expect(refused).toMatchObject({
        type: 'error',
        code: 'VALIDATION_ERROR',
      })
    } finally {
      page.close()
    }
  },
)
