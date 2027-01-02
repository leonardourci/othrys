import { setTimeout as sleep } from 'node:timers/promises'
import { log } from '#diagnostics/diagnostics.ts'
import { readSettings } from '#settings/store.ts'
import { TitanError } from '#store/errors.ts'
import { isDefaultHome } from '#store/paths.ts'
import { pointerOf } from '#tasks/ran-days.ts'
import { daysFilled, stretchesSaved } from '#tasks/times.ts'
import { agentPid } from '#agents/agent-memory.ts'
import { machinesIn } from './model.ts'
import { machineProgram } from './program.ts'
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

const idOf = ({ turn }: { turn: Turn }) => `${pointerOf(turn)}@${turn.from}`

const tellTo = ({
  address,
  turn,
}: {
  address: string
  turn: Turn
}) => tellRun({
  address,
  run: {
    id: idOf({ turn }),
    name: NEUTRAL_NAME,
    kind: 'turn',
    ref: pointerOf(turn),
    start: turn.from,
    ...(turn.to === undefined ? { pid: agentPid(turn) } : { end: turn.to }),
  },
})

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
  const stretches = stretchesSaved({
    period: {
      from: Date.parse(windowStart),
      to: Date.parse(windowEnd),
    },
  })

  for (const stretch of stretches) {
    const turn: Turn = {
      ...stretch,
      from: timeText({ at: stretch.from }),
      to: stretch.open ? undefined : timeText({ at: stretch.to }),
    }
    const known = kept.get(idOf({ turn }))
    const saysNothingNew = known !== undefined && (known.ended || stretch.open === true)

    if (stretch.from < Date.parse(windowStart) || saysNothingNew) {
      continue
    }

    try {
      await tellTo({
        address,
        turn,
      })
    } catch (error) {
      if (AWAY.includes(codeOf({ error }))) {
        throw error
      }

      logFailure({ error })
    }
  }
}

let missingSince: string | undefined
let telling = false
const lastTold = new Map<string, Promise<void>>()

const miss = ({ since }: { since: string }) => {
  missingSince = missingSince === undefined || since < missingSince ? since : missingSince
}

// KEEP: a trial on a home of its own shares this computer's othrys-vitals with the real Othrys.
function addressHere(): string | undefined {
  if (!isDefaultHome()) {
    return undefined
  }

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

async function waitForProcessOpenedAfterRunningIsSaved({ turn }: { turn: Turn }): Promise<void> {
  const until = Date.now() + PROCESS_WITHIN_MS

  while (agentPid(turn) === undefined && Date.now() < until) {
    await sleep(LOOK_AGAIN_MS)
  }
}

async function tellNow({ turn }: { turn: Turn }): Promise<void> {
  if (turn.to === undefined) {
    await waitForProcessOpenedAfterRunningIsSaved({ turn })
  }

  const address = missingSince === undefined ? addressHere() : undefined

  if (address === undefined) {
    tellRuns({ since: turn.from })

    return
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

export async function tellRunsOfBefore(): Promise<void> {
  await daysFilled()
  tellRuns({ since: timeText({ at: Date.now() - LOOK_BACK_MS }) })
}
