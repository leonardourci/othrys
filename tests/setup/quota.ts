import { readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { onTestFinished, vi } from 'vitest'
import { forgetReadings } from '#usage/usage.service.ts'
import { othrysHome } from '#store/paths.ts'
import type { Othrys } from './othrys.ts'
import { removeScratch } from './scratch.ts'

// A reading another test left for a shared login would pick the next test's account.
export async function forgetQuota(): Promise<void> {
  await forgetReadings()
  removeScratch({
    path: join(
      othrysHome(),
      'runtime',
      'quota',
    ),
  })
}

export function oldQuotaTool({ stuck = false }: { stuck?: boolean } = {}): () => void {
  const path = join(
    process.env.TMPDIR!,
    'othrys-run',
    'quota-axi-old',
  )
  writeFileSync(
    path,
    stuck ? 'stuck' : '',
  )
  const update = () => rmSync(
    path,
    { force: true },
  )
  onTestFinished(update)

  return update
}

export type QuotaAnswer =
  | 'codex-week'
  | 'ends-soon'
  | 'even'
  | 'five-hours-going'
  | 'half-an-hour-later'
  | 'one-hour-in'
  | 'spent'
  | 'week-only'

const RECORDED_TIME = /\d{4}-\d{2}-\d{2}T[\d:.]+Z/g

export function answerQuota({
  login,
  answer,
  at = new Date().toISOString(),
}: {
  login: string
  answer: QuotaAnswer
  at?: string
}): void {
  const recorded = readFileSync(
    join(
      import.meta.dirname,
      'fixtures',
      'quota-axi',
      `${answer}.json`,
    ),
    'utf8',
  )
  const { generatedAt } = JSON.parse(recorded) as { generatedAt: string }
  const since = Date.parse(at) - Date.parse(generatedAt)
  writeFileSync(
    join(
      login,
      'answer.json',
    ),
    recorded.replace(
      RECORDED_TIME,
      time => new Date(Date.parse(time) + since).toISOString(),
    ),
  )
}

// The first try carries the order to go on, later ones only point to it; each one ends with this line.
export const TRY_AFTER_LIMIT = 'Othrys: Resumed after a pause.'

// Refuses every try and keeps its time by the test's clock.
export function refuseTries({
  claude,
  titanId,
}: {
  claude: Othrys['claude']
  titanId: string
}): {
  times: string[]
  stop(): void
} {
  const times: string[] = []
  const { stop } = claude.plan({
    titan: titanId,
    match: ({ text }) => {
      const isTry = text.includes(TRY_AFTER_LIMIT)

      if (isTry) {
        times.push(vi.getMockedSystemTime()!.toISOString().slice(
          11,
          16,
        ))
      }

      return isTry
    },
    hold: true,
    repeat: true,
    quota: {
      status: 'rejected',
      rateLimitType: 'five_hour',
      resetsAt: Date.parse('2099-01-01T21:00:00Z') / 1000,
    },
  })
  onTestFinished(stop)

  return {
    times,
    stop,
  }
}
