// Runs for: apps/server/cli/version-name.ts, apps/server/cli/version.ts, apps/server/upgrade, apps/web/src/upgrade
// Holds: `check-upgrade`, which the page sends when What's new opens or the app comes back into view: it starts a check only when none started in the last 5 minutes.
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { beforeAll, expect, test } from 'vitest'
import { startOthrys, until, type Othrys, type Titan } from '../setup/othrys.ts'
import { upgradeFolder } from '../setup/upgrade.ts'

const AFTER_THE_WINDOW = 5 * 60_000 + 1

let othrys: Othrys
let owner: Titan
let clock = 0

beforeAll(async () => {
  const root = join(
    process.env.TMPDIR!,
    'upgrades',
  )
  mkdirSync(root)
  const folder = upgradeFolder({ root })
  othrys = await startOthrys({
    upgradeRoot: folder.install,
    upgradeCheckNow: () => clock,
  })
  owner = await othrys.titan()
})

const checkUpgrade = async () => (await owner.owner({ args: ['check-upgrade'] })).check

test(
  'an asked-for upgrade check runs at most once every 5 minutes',
  async () => {
    await owner.owner({
      args: [
        'settings',
        'set',
        '--json',
        JSON.stringify({ upgradeChannel: 'canary' }),
      ],
    })
    await until({
      what: 'the canary switch to check for an upgrade',
      check: () => othrys.home().upgrade?.checkedAt,
    })
    const switched = othrys.home().upgrade!.checkedAt

    expect(await checkUpgrade()).toContain('5 minutes')

    clock += AFTER_THE_WINDOW
    expect(await checkUpgrade()).toBe('started')
    await until({
      what: 'the asked-for check to finish',
      check: () => othrys.home().upgrade?.checkedAt !== switched,
    })
    const asked = othrys.home().upgrade!.checkedAt

    expect(await checkUpgrade()).toContain('5 minutes')
    expect(othrys.home().upgrade!.checkedAt).toBe(asked)

    clock += AFTER_THE_WINDOW
    expect(await checkUpgrade()).toBe('started')
    await until({
      what: 'the second asked-for check to finish',
      check: () => othrys.home().upgrade?.checkedAt !== asked,
    })
  },
)
