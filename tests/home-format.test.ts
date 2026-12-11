import { startDesktop } from '#setup/desktop.ts'
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { startOthrys } from './setup/othrys.ts'

const formatPath = () => join(
  process.env.OTHRYS_HOME!,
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
    ))).toMatchObject({ version: 1 })
    await othrys.restart({
      whileStopped: () => {
        writeFileSync(
          formatPath(),
          JSON.stringify({
            version: 1,
            future: { preserved: true },
          }),
        )
      },
    })
    expect(JSON.parse(readFileSync(
      formatPath(),
      'utf8',
    ))).toEqual({
      version: 1,
      future: { preserved: true },
    })

    const marker = JSON.stringify({
      version: 2,
      future: { preserved: true },
    })
    let before: string[] = []
    await expect(othrys.restart({
      whileStopped: () => {
        writeFileSync(
          formatPath(),
          marker,
        )
        writeFileSync(
          join(
            process.env.OTHRYS_HOME!,
            'settings.json',
          ),
          '{"global":{"upgradeChannel":"development"}}',
        )
        before = readdirSync(process.env.OTHRYS_HOME!).sort()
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
    expect(readdirSync(process.env.OTHRYS_HOME!).sort()).toEqual(before)
    expect(readFileSync(
      formatPath(),
      'utf8',
    )).toBe(marker)
    expect(readFileSync(
      join(
        process.env.OTHRYS_HOME!,
        'settings.json',
      ),
      'utf8',
    )).toContain('development')
  },
)
