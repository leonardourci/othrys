import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { othrysHome } from '#store/paths.ts'
import { privateDir, replaceFile } from '#store/storage.ts'
import type { QuotaReading } from './dispatch.ts'

interface KeptReading {
  folder: string
  provider: string
  readAt: string
  effective: NonNullable<QuotaReading['effective']>
  models?: QuotaReading['models']
}

const quotaCachePath = ({ account }: { account: string }) => join(
  othrysHome(),
  'runtime',
  'quota',
  `account-${encodeURIComponent(account)}.json`,
)

export function keepReading({
  account,
  folder,
  provider,
  reading,
  at,
}: {
  account: string
  folder: string
  provider: string
  reading: QuotaReading
  at: Date
}): void {
  if (!reading.effective) {
    return
  }

  const path = quotaCachePath({ account })
  privateDir({ dir: dirname(path) })
  const kept: KeptReading = {
    folder,
    provider,
    readAt: at.toISOString(),
    effective: reading.effective,
    ...(reading.models ? { models: reading.models } : {}),
  }
  replaceFile({
    path,
    text: `${JSON.stringify(kept)}\n`,
  })
}

export function keptReading({
  account,
  folder,
  provider,
}: {
  account: string
  folder: string
  provider: string
}): KeptReading | undefined {
  try {
    const reading = JSON.parse(readFileSync(
      quotaCachePath({ account }),
      'utf8',
    )) as KeptReading | null

    if (!reading?.effective || reading.folder !== folder || reading.provider !== provider) {
      return undefined
    }

    const invalidModels = reading.models !== undefined && !Array.isArray(reading.models)

    if (!Number.isFinite(Date.parse(reading.readAt)) || invalidModels) {
      return undefined
    }

    return reading
  } catch (error) {
    if (error instanceof SyntaxError || (error instanceof Error && 'code' in error && error.code === 'ENOENT')) {
      return undefined
    }

    throw error
  }
}
