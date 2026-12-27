import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { delimiter, join } from 'node:path'
import { onTestFinished, vi } from 'vitest'
import { forgetReadings } from '#accounts/usage.service.ts'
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

const QUOTA_TOOL = 'quota-axi'
const NPM_REFUSED = `npm error code EACCES
npm error syscall mkdir
npm error path /usr/local/lib/node_modules/quota-axi
npm error errno -13`

function folderWithoutQuotaTool({
  folder,
  copy,
}: {
  folder: string
  copy: string
}): string {
  if (!existsSync(join(
    folder,
    QUOTA_TOOL,
  ))) {
    return folder
  }

  mkdirSync(copy)

  for (const name of readdirSync(folder).filter(name => name !== QUOTA_TOOL)) {
    symlinkSync(
      join(
        folder,
        name,
      ),
      join(
        copy,
        name,
      ),
    )
  }

  return copy
}

export function missingQuotaTool({ stuck = false }: { stuck?: boolean } = {}): void {
  const folder = mkdtempSync(join(
    process.env.TMPDIR!,
    'no-quota-axi-',
  ))
  const installed = join(
    folder,
    'installed',
  )
  mkdirSync(installed)
  const quotaTool = join(
    process.env.TMPDIR!,
    'othrys-run',
    'bin',
    QUOTA_TOOL,
  )
  const install = `ln -s '${quotaTool}' '${installed}/${QUOTA_TOOL}' && echo 'added 5 packages in 2s'`
  const refuse = `echo '${NPM_REFUSED}' >&2\nexit 243`
  writeFileSync(
    join(
      installed,
      'npm',
    ),
    `#!/bin/sh\n[ "$*" = 'install -g ${QUOTA_TOOL}' ] || exit 79\n${stuck ? refuse : install}\n`,
    { mode: 0o755 },
  )
  const folders = process.env.PATH!.split(delimiter).map((
    folderOnPath,
    index,
  ) => folderWithoutQuotaTool({
    folder: folderOnPath,
    copy: join(
      folder,
      String(index),
    ),
  }))
  vi.stubEnv(
    'PATH',
    [
      installed,
      ...folders,
    ].join(delimiter),
  )
  onTestFinished(() => {
    vi.unstubAllEnvs()
  })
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

export const TRY_MESSAGE_MARK = 'Othrys: Resumed after a pause.'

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
      const isTry = text.includes(TRY_MESSAGE_MARK)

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
