import { setTimeout as sleep } from 'node:timers/promises'
import { log } from '#core/diagnostics.ts'
import { readSettings } from '#settings/store.ts'
import { TitanError } from '#store/errors.ts'
import { ranBetween } from '#tasks/times.ts'
import { agentPid } from '#workers/agent-memory.ts'
import { machinesIn } from './model.ts'
import { machineProgram } from './program.ts'
import { pointerOf } from './ran.ts'
import { askRuns, tellRun } from './vitals.ts'

const NEUTRAL_NAME = 'Othrys task'
const LOOK_BACK_MS = 7 * 24 * 60 * 60_000
const PROCESS_WITHIN_MS = 2_000
const LOOK_AGAIN_MS = 100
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

interface Turn {
  titan: string
  task: string
  from: string
  to?: string
}

const tellTo = ({
  address,
  turn,
}: {
  address: string
  turn: Turn
}) => {
  const pointer = pointerOf(turn)

  return tellRun({
    address,
    run: {
      id: `${pointer}@${turn.from}`,
      name: NEUTRAL_NAME,
      kind: 'turn',
      ref: pointer,
      start: turn.from,
      ...(turn.to === undefined ? { pid: agentPid(turn) } : { end: turn.to }),
    },
  })
}

async function tellSince({
  address,
  since,
}: {
  address: string
  since: string
}): Promise<void> {
  const windowEnd = timeText({ at: Date.now() + 1 })
  const windowStart = timeText({ at: Date.parse(since) - 1 })
  const kept = new Map((await askRuns({
    address,
    from: windowStart,
    to: windowEnd,
  })).map(run => [
    run.id,
    run,
  ]))
  const { tasks } = await ranBetween({
    period: {
      from: windowStart,
      to: windowEnd,
    },
    now: windowEnd,
  })

  for (const row of tasks) {
    const pointer = pointerOf(row)

    for (const span of row.spans) {
      const id = `${pointer}@${span.from}`
      const known = kept.get(id)
      const saysNothingNew = known !== undefined && (known.ended || span.open === true)

      const beganBeforeWindow = span.from === windowStart

      if (beganBeforeWindow || saysNothingNew) {
        continue
      }

      try {
        await tellTo({
          address,
          turn: {
            ...row,
            from: span.from,
            to: span.open ? undefined : span.to,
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

let missingSince: string | undefined
let telling = false
const lastTold = new Map<string, Promise<void>>()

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

// A turn is saved as running before its process is opened.
async function waitForProcess({ turn }: { turn: Turn }): Promise<void> {
  const until = Date.now() + PROCESS_WITHIN_MS

  while (agentPid(turn) === undefined && Date.now() < until) {
    await sleep(LOOK_AGAIN_MS)
  }
}

async function tellNow({ turn }: { turn: Turn }): Promise<void> {
  const address = missingSince === undefined ? addressHere() : undefined

  if (address === undefined) {
    tellRuns({ since: turn.from })

    return
  }

  if (turn.to === undefined) {
    await waitForProcess({ turn })
  }

  try {
    await tellTo({
      address,
      turn,
    })
  } catch (error) {
    if (AWAY.includes(codeOf({ error }))) {
      miss({ since: turn.from })
    } else {
      logFailure({ error })
    }
  }
}

export function tellTurn({ ...turn }: Turn): void {
  const pointer = pointerOf(turn)
  const before = lastTold.get(pointer) ?? Promise.resolve()
  const told = before.then(() => tellNow({ turn })).finally(() => {
    if (lastTold.get(pointer) === told) {
      lastTold.delete(pointer)
    }
  })
  lastTold.set(
    pointer,
    told,
  )
}

export const tellRunsOfBefore = () => tellRuns({
  since: timeText({ at: Date.now() - LOOK_BACK_MS }),
})
