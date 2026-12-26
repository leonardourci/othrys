// Runs for: apps/server/app, apps/server/connection, apps/server/store
import { spawnSync } from 'node:child_process'
import { startDesktop } from '#setup/desktop.ts'
import { othrysHome } from '#store/paths.ts'
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { startOthrys } from '../setup/othrys.ts'

const formatPath = () => join(
  othrysHome(),
  'home-format.json',
)
const NEWER_FORMAT = 'This home was upgraded by a newer canary. Wait for the next stable, or ask your Titan to restore the backup taken before the upgrade.'

test(
  'homes record their format, preserve future marker fields and refuse a newer format before changing data',
  async () => {
    const othrys = await startOthrys()
    expect(JSON.parse(readFileSync(
      formatPath(),
      'utf8',
    ))).toMatchObject({ version: 2 })
    await othrys.restart({
      whileStopped: () => {
        writeFileSync(
          formatPath(),
          JSON.stringify({
            version: 2,
            future: { preserved: true },
          }),
        )
      },
    })
    expect(JSON.parse(readFileSync(
      formatPath(),
      'utf8',
    ))).toEqual({
      version: 2,
      future: { preserved: true },
    })

    const marker = JSON.stringify({
      version: 3,
      future: { preserved: true },
    })
    const home = othrysHome()
    const settings = join(
      home,
      'settings.json',
    )
    const settingsBefore = '{"global":{"upgradeChannel":"development"}}'
    let before: string[] = []
    await expect(othrys.restart({
      whileStopped: () => {
        writeFileSync(
          formatPath(),
          marker,
        )
        writeFileSync(
          settings,
          settingsBefore,
        )
        before = readdirSync(home).sort()
      },
    })).rejects.toMatchObject({
      message: NEWER_FORMAT,
      code: 'HOME_FORMAT_NEWER',
    })
    await expect(startDesktop({
      node: process.execPath,
      cli: '/unused',
    })).rejects.toMatchObject({
      message: NEWER_FORMAT,
      code: 'HOME_FORMAT_NEWER',
    })
    expect(readdirSync(home).sort()).toEqual(before)
    expect(readFileSync(
      formatPath(),
      'utf8',
    )).toBe(marker)
    expect(readFileSync(
      settings,
      'utf8',
    )).toBe(settingsBefore)
  },
)

test(
  'the installed launcher refuses a newer home before opening the startup lock',
  () => {
    const home = join(
      othrysHome(),
      'newer-bootstrap',
    )
    mkdirSync(home)
    writeFileSync(
      join(
        home,
        'home-format.json',
      ),
      JSON.stringify({ version: 3 }),
    )
    const result = spawnSync(
      process.execPath,
      [
        join(
          import.meta.dirname,
          '../../dist/cli/othrys.js',
        ),
        'serve',
        '--port',
        '0',
        '--json',
      ],
      {
        env: {
          ...process.env,
          OTHRYS_HOME: home,
        },
        encoding: 'utf8',
      },
    )
    expect(result.status).toBe(1)
    expect(JSON.parse(result.stderr)).toMatchObject({
      code: 'HOME_FORMAT_NEWER',
      error: NEWER_FORMAT,
    })
    expect(readdirSync(home)).toEqual(['home-format.json'])
  },
)
