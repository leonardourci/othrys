import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { TitanError } from './errors.ts'
import { othrysHome } from './paths.ts'
import { privateDir, replaceFile } from './storage.ts'
import { NEW_LAYOUT_FORMAT } from './layout-migration.ts'

const HOME_FORMAT_VERSION = readFormatVersion({
  text: readFileSync(
    new URL(
      './home-format.json',
      import.meta.url,
    ),
    'utf8',
  ),
})
const NEWER_FORMAT = 'This home was upgraded by a newer canary. Wait for the next stable, or ask your Titan to restore the backup taken before the upgrade.'

export function ensureHomeFormat({
  initialize = false,
  supportedVersion = HOME_FORMAT_VERSION,
}: {
  initialize?: boolean
  supportedVersion?: number
} = {}): void {
  const path = join(
    othrysHome(),
    'home-format.json',
  )
  let text: string

  try {
    text = readFileSync(
      path,
      'utf8',
    )
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw error
    }

    if (initialize) {
      privateDir({ dir: othrysHome() })
      replaceFile({
        path,
        text: `${JSON.stringify({ version: NEW_LAYOUT_FORMAT })}\n`,
      })
    }

    return
  }

  const version = readFormatVersion({ text })

  if (version > supportedVersion) {
    throw new TitanError({
      code: 'HOME_FORMAT_NEWER',
      message: NEWER_FORMAT,
    })
  }
}

export function readFormatVersion({ text }: { text: string }): number {
  const saved: unknown = JSON.parse(text)
  const version = typeof saved === 'object' && saved !== null && 'version' in saved ? saved.version : undefined

  if (typeof version !== 'number' || !Number.isSafeInteger(version) || version < 1) {
    throw new TitanError({
      code: 'HOME_FORMAT_INVALID',
      message: 'The home-format.json data format version must be a positive whole number.',
    })
  }

  return version
}
