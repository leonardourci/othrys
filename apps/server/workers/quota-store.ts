import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { othrysHome } from '#store/paths.ts'
import { privateDir, replaceFile } from '#store/storage.ts'
import type { QuotaReading } from './dispatch.ts'
import type { AccountReading } from '#usage/reading.ts'

interface KeptReading {
  folder: string
  provider: string
  readAt: string
  effective: NonNullable<QuotaReading['effective']>
  windows?: QuotaReading['windows']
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
    ...(reading.windows ? { windows: reading.windows } : {}),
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

    const invalidLists = [
      reading.models,
      reading.windows,
    ].some(list => list !== undefined && !Array.isArray(list))

    if (!Number.isFinite(Date.parse(reading.readAt)) || invalidLists) {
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

interface KeptUsage {
  folder: string
  provider: string
  good?: AccountReading
  retryAfter?: string
}

const usagePath = ({ account }: { account: string }) => join(
  othrysHome(),
  'runtime',
  'quota',
  `usage-${encodeURIComponent(account)}.json`,
)

export function keepUsage({
  account,
  ...kept
}: KeptUsage & { account: string }): void {
  const path = usagePath({ account })
  privateDir({ dir: dirname(path) })
  replaceFile({
    path,
    text: `${JSON.stringify(kept)}\n`,
  })
}

export function keptUsage({
  account,
  folder,
  provider,
}: {
  account: string
  folder: string
  provider: string
}): KeptUsage | undefined {
  try {
    const kept = JSON.parse(readFileSync(
      usagePath({ account }),
      'utf8',
    )) as KeptUsage | null

    return kept?.folder === folder && kept.provider === provider ? kept : undefined
  } catch (error) {
    if (error instanceof SyntaxError || (error instanceof Error && 'code' in error && error.code === 'ENOENT')) {
      return undefined
    }

    throw error
  }
}
