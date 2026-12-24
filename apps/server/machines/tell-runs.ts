import { log } from '#core/diagnostics.ts'
import { readSettings } from '#settings/store.ts'
import { TitanError } from '#store/errors.ts'
import { ranBetween } from '#tasks/times.ts'
import { agentPid } from '#workers/agent-memory.ts'
import { machinesIn } from './model.ts'
import { machineProgram } from './program.ts'
import { pointerOf } from './ran.ts'
import { askRuns, tellRun } from './vitals.ts'

// What anybody who may read othrys-vitals sees, in place of the title.
const NAME = 'Othrys task'
const LOOK_BACK_MS = 7 * 24 * 60 * 60_000
const AWAY = [
  'MACHINE_UNREACHABLE',
  'VITALS_TOO_OLD',
]

const timeText = ({ at }: { at: number }) => new Date(at).toISOString()

const codeOf = ({ error }: { error: unknown }) => error instanceof TitanError ? error.code : ''

function logFailure({ error }: { error: unknown }): void {
  log({
    level: 'error',
    operation: 'machines.tell',
    error,
  })
}

async function tellSince({
  address,
  since,
}: {
  address: string
  since: string
}): Promise<void> {
  // One millisecond on, so a turn that began in this one is not empty.
  const now = timeText({ at: Date.now() + 1 })
  // A turn from before this moment comes back cut to it, which tells it from one that began at `since`.
  const from = timeText({ at: Date.parse(since) - 1 })
  const kept = new Map((await askRuns({
    address,
    from,
    to: now,
  })).map(run => [
    run.id,
    run,
  ]))
  const { tasks } = await ranBetween({
    period: {
      from,
      to: now,
    },
    now,
  })

  for (const row of tasks) {
    const pointer = pointerOf(row)

    for (const span of row.spans) {
      const id = `${pointer}@${span.from}`
      const known = kept.get(id)
      const saysNothingNew = known !== undefined && (known.ended || span.open === true)

      if (span.from === from || saysNothingNew) {
        continue
      }

      try {
        await tellRun({
          address,
          run: {
            id,
            name: NAME,
            kind: 'turn',
            ref: pointer,
            start: span.from,
            ...(span.open ? { pid: agentPid(row) } : { end: span.to }),
          },
        })
      } catch (error) {
        if (AWAY.includes(codeOf({ error }))) {
          throw error
        }

        logFailure({ error })
      }
    }
  }
}

// From here on othrys-vitals may miss turns. The saved times have them, so no list is kept.
let missingSince: string | undefined
let telling = false

const miss = ({ since }: { since: string }) => {
  missingSince = missingSince === undefined || since < missingSince ? since : missingSince
}

function addressHere(): string | undefined {
  const [here] = machinesIn({ settings: readSettings().settings.machines })
  const installed = machineProgram()?.installed ?? true

  return installed ? here!.address : undefined
}

async function tellMissing(): Promise<void> {
  telling = true

  while (missingSince !== undefined) {
    const since = missingSince
    missingSince = undefined

    try {
      const address = addressHere()

      if (address === undefined) {
        miss({ since })
        break
      }

      await tellSince({
        address,
        since,
      })
    } catch (error) {
      miss({ since })

      if (!AWAY.includes(codeOf({ error }))) {
        logFailure({ error })
      }

      break
    }
  }

  telling = false
}

export function tellRuns({ since }: { since?: string } = {}): void {
  if (since !== undefined) {
    miss({ since })
  }

  if (!telling) {
    void tellMissing()
  }
}

export const tellRunsOfBefore = () => tellRuns({
  since: timeText({ at: Date.now() - LOOK_BACK_MS }),
})
