import { readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { onTestFinished } from 'vitest'
import { forgetReadings } from '#usage/usage.service.ts'
import { othrysHome } from '#store/paths.ts'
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
