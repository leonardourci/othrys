import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { othrysHome } from '#store/paths.ts'
import { privateDir, replaceFile } from '#store/storage.ts'
import type { QuotaReading } from './dispatch.ts'

export interface KeptReading {
  readAt: string
  effective: NonNullable<QuotaReading['effective']>
  models?: QuotaReading['models']
}

// A cache of each account's last readable quota, so an unreadable one still ranks; deleting it only loses that fallback.
const keptPath = ({ account }: { account: string }) => join(
  othrysHome(),
  'runtime',
  'quota',
  `${account}.json`,
)

export function keepReading({
  account,
  reading,
  at,
}: {
  account: string
  reading: QuotaReading
  at: Date
}): void {
  if (!reading.effective) {
    return
  }

  privateDir({
    dir: join(
      othrysHome(),
      'runtime',
      'quota',
    ),
  })
  const kept: KeptReading = {
    readAt: at.toISOString(),
    effective: reading.effective,
    ...(reading.models ? { models: reading.models } : {}),
  }
  replaceFile({
    path: keptPath({ account }),
    text: `${JSON.stringify(kept)}\n`,
  })
}

export function keptReading({ account }: { account: string }): KeptReading | undefined {
  const path = keptPath({ account })

  if (!existsSync(path)) {
    return undefined
  }

  try {
    return JSON.parse(readFileSync(
      path,
      'utf8',
    )) as KeptReading
  } catch (error) {
    if (error instanceof SyntaxError) {
      return undefined
    }

    throw error
  }
}
