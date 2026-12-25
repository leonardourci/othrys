import { appendFileSync, existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { log } from '#core/diagnostics.ts'
import { othrysHome } from '#store/paths.ts'
import { privateDir } from '#store/storage.ts'
import { TITAN_CARD } from '#titan/identity.ts'

const FOLDER = 'ran'
const FILLED = 'filled'
const VERSION = 1
const DAY_MS = 24 * 60 * 60_000
const DAY_FILE = /^\d{4}-\d{2}-\d{2}\.jsonl$/
const DAYS_KEPT_IN_MEMORY = 100

export interface Period {
  from: number
  to: number
}

export interface Stretch extends Period {
  titan: string
  task: string
}

export const TITAN_POINTER = `${TITAN_CARD}/`

export const pointerOf = ({
  titan,
  task,
}: Pick<Stretch, 'titan' | 'task'>) => task === TITAN_CARD ? `${TITAN_POINTER}${titan}` : task

const folder = () => join(
  othrysHome(),
  FOLDER,
)

const startOfDay = ({ at }: { at: number }) => Math.floor(at / DAY_MS) * DAY_MS

const fileOf = ({ day }: { day: number }) => join(
  folder(),
  `${new Date(day).toISOString()
    .slice(
      0,
      10,
    )}.jsonl`,
)

const inMemory = new Map<string, Stretch[]>()

function parsed({ text }: { text: string }): Stretch[] {
  return text.split('\n').flatMap(part => {
    try {
      const {
        v,
        titan,
        task,
        from,
        to,
      } = JSON.parse(part) as {
        v: number
        titan: string
        task: string
        from: string
        to: string
      }

      return v === VERSION ? [
        {
          titan,
          task,
          from: Date.parse(from),
          to: Date.parse(to),
        },
      ] : []
    } catch {
      return []
    }
  })
}

function readFile({ file }: { file: string }): Stretch[] {
  const known = inMemory.get(file)

  if (known) {
    return known
  }

  const stretches = existsSync(file) ? parsed({
    text: readFileSync(
      file,
      'utf8',
    ),
  }) : []

  if (inMemory.size >= DAYS_KEPT_IN_MEMORY) {
    inMemory.delete(inMemory.keys().next().value!)
  }

  inMemory.set(
    file,
    stretches,
  )

  return stretches
}

function daysOf({
  from,
  to,
}: Period): number[] {
  const first = startOfDay({ at: from })

  return Array.from(
    {
      length: Math.max(
        0,
        Math.ceil((to - first) / DAY_MS),
      ),
    },
    (
      _,
      index,
    ) => first + index * DAY_MS,
  )
}

const lineOf = ({
  titan,
  task,
  from,
  to,
}: Stretch) => `${JSON.stringify({
  v: VERSION,
  titan,
  task,
  from: new Date(from).toISOString(),
  to: new Date(to).toISOString(),
})}\n`

const keyOf = ({
  from,
  to,
  ...subject
}: Stretch) => `${pointerOf(subject)} ${from} ${to}`

// Each day that a stretch touches holds the whole of it, so one day's file answers for that day.
export function saveStretches({ stretches }: { stretches: Stretch[] }): void {
  const byFile = Map.groupBy(
    stretches.flatMap(stretch => daysOf(stretch).map(day => ({
      file: fileOf({ day }),
      stretch,
    }))),
    ({ file }) => file,
  )

  for (const [
    file,
    found,
  ] of byFile) {
    const saved = readFile({ file })
    const known = new Set(saved.map(keyOf))
    const news = found.map(({ stretch }) => stretch).filter(stretch => !known.has(keyOf(stretch)))

    if (news.length) {
      privateDir({ dir: folder() })
      appendFileSync(
        file,
        news.map(lineOf).join(''),
        { mode: 0o600 },
      )
      saved.push(...news)
    }
  }
}

const savedDays = (): number[] => (existsSync(folder()) ? readdirSync(folder()) : [])
  .filter(name => DAY_FILE.test(name))
  .map(name => Date.parse(name.slice(
    0,
    10,
  )))
  .sort((
    a,
    b,
  ) => a - b)

export function savedStretches({ period }: { period: Period }): Stretch[] {
  const first = startOfDay({ at: period.from })

  return savedDays().filter(day => day >= first && day < period.to)
    .flatMap(day => readFile({ file: fileOf({ day }) }).filter(stretch => {
      const inEarlierDay = day > first && stretch.from < day

      return !inEarlierDay && stretch.to > period.from && stretch.from < period.to
    }))
}

const filledFile = () => join(
  folder(),
  FILLED,
)

export function markFilled(): void {
  privateDir({ dir: folder() })
  writeFileSync(
    filledFile(),
    '',
    { mode: 0o600 },
  )
}

// A turn that could not be written would stay a gap, so the next start fills every day again.
export function saveEndedTurn({ turn }: { turn: Stretch }): void {
  try {
    saveStretches({ stretches: [turn] })
  } catch (error) {
    log({
      level: 'error',
      operation: 'ran.append',
      titanId: turn.titan,
      taskId: turn.task,
      error,
    })
    rmSync(
      filledFile(),
      { force: true },
    )
  }
}

export const forgetDays = () => inMemory.clear()

// From when a start looks for turns the files miss, a day before the newest one, or nothing while they were never filled.
export function lookFrom(): number | undefined {
  if (!existsSync(filledFile())) {
    return undefined
  }

  const newest = savedDays().at(-1)

  return newest === undefined ? 0 : newest - DAY_MS
}
