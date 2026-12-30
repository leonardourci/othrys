import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { background } from '#app/background.ts'
import { COMPACTION_DEADLINE_MS } from '#agents/compaction/control.ts'
import type { Compaction } from '#agents/compaction/model.ts'
import { activeCompaction, COMPACT_COMMAND } from '#agents/compaction/state.ts'
import type { UsageReading } from '#agents/provider.ts'
import { inscribeOperation } from '#chat/history.ts'
import { titanWorking } from '#messages/chat-queue.ts'
import { queuedTitanMessages } from '#messages/queue/state.ts'
import { titanDeliveryId } from '#messages/received.ts'
import { mayRun } from '#pauses/gate.ts'
import { applyDecision } from '#store/decision.ts'
import { readChanges } from '#store/event-log.ts'
import { titanHidden } from '#settings/store.ts'
import { titanDir } from '#store/home-migration.ts'
import type { TitanState } from '#store/model.ts'
import { loadTitan } from '#store/store.ts'
import { replaceFile } from '#store/storage.ts'
import type { Writer } from '#store/writer.ts'
import { ownerActor } from '#titan/actors.ts'
import { TITAN_CARD } from '#titan/identity.ts'
import { operationEvent } from '#titan/operations.ts'
import { QUIET_REPLY } from '#titan/titan.ts'
import type { Host, Live } from '#workers/hosting/host-types.ts'
import { sessionId } from '#workers/session-attachments.ts'
import { sessionCommand } from '#workers/session-seam.ts'
import { AUTOMATIC_INSCRIBE_PREFIX, automaticCompactionPass, automaticInscribeInput } from './names.ts'

const AUTOMATIC_INSCRIBE_FRACTION = 0.85
const AUTOMATIC_INSCRIBE_DEADLINE_MS = COMPACTION_DEADLINE_MS

// KEEP: Recovery saves this error only once the runner's replay shows no result, so it marks a compaction to request again.
export const COMPACTION_CUT_BY_RESTART = 'Othrys restarted during compaction'

const cutByRestart = ({ operation }: { operation?: Compaction }) => operation?.state === 'failed'
  && operation.error === COMPACTION_CUT_BY_RESTART

interface Filling {
  id: string
  runningSince?: string
  phase: 'inscribe' | 'compact' | 'done'
  ask: string
  compact: string
  compactAttempt?: number
  observedCompaction?: string
  compactedBelowThreshold?: true
}

interface Checkpoint {
  session: string
  armed: boolean
  compaction?: string
  missedCompaction?: string
  reading?: Pick<UsageReading, 'used' | 'window'>
  normalTurn?: boolean
  filling?: Filling
}

export const ownerInputWaiting = ({ state }: { state: TitanState }) =>
  queuedTitanMessages({ state }).some(message => ownerActor({ actor: message.actor }))
  || (state.messageQueue?.handed?.length ?? 0) > 0

export function automaticInscribeParent({
  state,
  id,
}: {
  state: TitanState
  id: string
}): string | undefined {
  if (!automaticInscribeInput({ id })) {
    return undefined
  }

  const pass = state.historyMilestones?.find(item => item.id === id)
  const receipt = pass?.receipts?.[0]?.id
  const started = receipt === undefined ? undefined : state.eventIds[receipt]
  const compacted = state.cards[TITAN_CARD]?.compaction?.operations.findLast(operation => {
    const milestone = state.historyMilestones?.find(item => item.id === operation.id)

    return operation.state === 'done' && started !== undefined && milestone !== undefined
      && milestone.seq > started
  })

  return compacted?.id ?? pass?.parent
}

function compactionFromElsewhere({
  state,
  filling,
}: {
  state: TitanState
  filling: Filling
}): string | undefined {
  const parent = automaticInscribeParent({
    state,
    id: filling.id,
  })
  const requestedForFilling = parent !== undefined
    && automaticCompactionPass({ id: parent }) === filling.id

  return requestedForFilling ? undefined : parent
}

const checkpointPath = ({ titanId }: { titanId: string }) => join(
  titanDir({ titanId }),
  'automatic-inscribe.json',
)

function readCheckpoint({ titanId }: { titanId: string }): Checkpoint | undefined {
  try {
    return JSON.parse(readFileSync(
      checkpointPath({ titanId }),
      'utf8',
    )) as Checkpoint
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) {
      throw error
    }
  }
}

export function unfinishedAutomaticPass({ titanId }: { titanId: string }): {
  id: string
  session: string
} | undefined {
  const checkpoint = readCheckpoint({ titanId })

  if (!checkpoint?.filling || checkpoint.filling.phase === 'done') {
    return undefined
  }

  return {
    id: checkpoint.filling.id,
    session: checkpoint.session,
  }
}

function reportedFullness({ reading }: { reading: Checkpoint['reading'] }): number | undefined {
  const used = reading?.used
  const window = reading?.window

  if (typeof used !== 'number' || typeof window !== 'number') {
    return undefined
  }

  if (!Number.isFinite(used) || used < 0 || !Number.isFinite(window) || window <= 0) {
    return undefined
  }

  return used / window
}

export function createAutomaticInscribe({
  titanId,
  live,
  queuedTitan,
  readings,
  closing,
  at,
  write,
  titan,
  changed,
}: {
  titanId: string
  live: ReadonlyMap<string, Live>
  queuedTitan: ReadonlySet<string>
  readings: ReadonlyMap<string, UsageReading>
  closing(): boolean
  at(): string
  write<T>({ fn }: { fn: ({ writer }: { writer: Writer }) => T }): Promise<T>
  titan: Host['titan']
  changed(): void
}) {
  const path = checkpointPath({ titanId })
  let checkpoint = readCheckpoint({ titanId })
  let running = false
  let recheck = false
  let deadline: ReturnType<typeof setTimeout> | undefined

  const save = () => replaceFile({
    path,
    text: `${JSON.stringify(checkpoint)}\n`,
  })

  const recordPass = async ({
    filling,
    action,
    error,
  }: {
    filling: Filling
    action: 'start' | 'fail'
    error?: string
  }) => {
    const alreadyRecorded = ({ state }: { state: TitanState }) => {
      const saved = state.historyMilestones?.find(item => item.id === filling.id)

      return saved !== undefined && (action === 'start' || saved.state !== 'started')
    }

    if (alreadyRecorded({ state: loadTitan({ titanId }).state })) {
      return
    }

    await write({
      fn: ({ writer }) => {
        if (alreadyRecorded({ state: writer.state })) {
          return
        }

        const operation = inscribeOperation({
          state: writer.state,
          id: filling.id,
          action,
          error,
        })
        const parent = automaticInscribeParent({
          state: writer.state,
          id: filling.id,
        })
        operation.parent = parent ?? filling.observedCompaction ?? `manual:${filling.compact}`
        applyDecision({
          writer,
          decision: operationEvent({
            state: writer.state,
            operation,
            meta: {
              actor: 'othrys',
              at: at(),
            },
          }),
        })
      },
    })
  }

  const failPass = async ({
    filling,
    error,
  }: {
    filling: Filling
    error: string
  }) => {
    await recordPass({
      filling,
      action: 'start',
    })
    await recordPass({
      filling,
      action: 'fail',
      error,
    })
  }

  const mayAskTitan = ({ state }: { state: TitanState }) => {
    const heldInputs = state.cards[TITAN_CARD]?.compaction?.inputs ?? []
    const ownerInputHeld = heldInputs.some(input => ownerActor({ actor: input.actor }))
    const ownerFirst = ownerInputHeld || ownerInputWaiting({ state })
    const titanDown = state.titanStatus?.state === 'down'

    return !ownerFirst && !titanDown && queuedTitan.size === 0 && !state.titanOperation
  }

  const quiet = ({
    state,
    entry,
  }: {
    state: TitanState
    entry: Live
  }) => {
    const work = entry.session?.snapshot().work
    const betweenTurns = work !== undefined && work.runningTurns.length === 0
      && work.runningTools.length === 0 && work.unsettledInputs.length === 0
      && work.pendingControls.length === 0 && (work.queue.knowledge !== 'known' || work.queue.count === 0)

    return betweenTurns && mayAskTitan({ state }) && !titanWorking({ state }) && entry.activity !== 'working'
      && entry.untaken.size === 0 && !activeCompaction({ card: state.cards[TITAN_CARD] })
  }

  const armDeadline = ({ filling }: { filling?: Filling }) => {
    clearTimeout(deadline)

    if (filling?.phase !== 'inscribe' || filling.runningSince === undefined) {
      return
    }

    const ends = Date.parse(filling.runningSince) + AUTOMATIC_INSCRIBE_DEADLINE_MS
    const remaining = ends - Date.parse(at())

    if (remaining > 0) {
      deadline = setTimeout(
        () => background({
          name: 'automatic inscribe deadline',
          run: reconcile,
        }),
        remaining,
      ).unref()
    }
  }

  // KEEP: An ended operation never reopens and a delivery ID is used once, so the next request needs an ID of its own.
  const renewCompact = ({ filling }: { filling: Filling }) => {
    const attempt = (filling.compactAttempt ?? 1) + 1
    filling.compactAttempt = attempt
    filling.compact = `${filling.id}:compact:${attempt}`
    save()
  }

  const requestCompact = async ({ filling }: { filling: Filling }) => {
    const { eventIds } = loadTitan({ titanId }).state

    const delivered = ({ release }: { release: boolean }) => titanDeliveryId({
      message: { id: filling.compact },
      release,
    }) in eventIds

    if (delivered({ release: true })) {
      renewCompact({ filling })
    }

    await titan({
      id: filling.compact,
      actor: 'othrys',
      text: COMPACT_COMMAND,
      release: delivered({ release: false }),
    })
  }

  const compactOrComplete = async ({
    record,
    filling,
    compacted,
  }: {
    record: Checkpoint
    filling: Filling
    compacted: string
  }) => {
    const operations = loadTitan({ titanId }).state.cards[TITAN_CARD]?.compaction?.operations ?? []
    const operation = operations.find(operation => operation.id === compacted)

    if (cutByRestart({ operation })) {
      renewCompact({ filling })
    } else if (operation && operation.state !== 'running') {
      filling.phase = 'done'
      record.armed = filling.compactedBelowThreshold === true
      save()
      changed()

      return
    }

    await requestCompact({ filling })
  }

  const reconcile = async () => {
    if (running) {
      recheck = true

      return
    }

    if (closing() || titanHidden({ titanId })) {
      return
    }

    running = true

    try {
      let state = loadTitan({ titanId }).state
      const card = state.cards[TITAN_CARD]
      const agent = card?.agent

      if (!agent || agent.host !== 'othrys') {
        return
      }

      const session = sessionId({ agent })
      const entry = live.get(session)

      if (!entry) {
        const record = checkpoint?.session === session ? checkpoint : undefined
        const filling = record?.filling
        const cutTurnStillOpen = titanWorking({ state })

        if (!record || !filling || filling.phase === 'done' || cutTurnStillOpen || !mayAskTitan({ state })
          || !mayRun({
            state,
            card,
            account: agent.account ?? null,
          })) {
          return
        }

        await failPass({
          filling,
          error: 'The native session ended before the automatic pass completed',
        })
        state = loadTitan({ titanId }).state
        const elsewhere = compactionFromElsewhere({
          state,
          filling,
        })

        if (elsewhere) {
          filling.observedCompaction = elsewhere
          record.compaction = elsewhere
        }

        filling.phase = 'compact'
        save()
        await compactOrComplete({
          record,
          filling,
          compacted: filling.observedCompaction ?? `manual:${filling.compact}`,
        })

        return
      }

      if (!entry.session || entry.caughtUp) {
        return
      }

      const operations = card.compaction?.operations ?? []
      const latest = operations.findLast(operation => operation.session === session && operation.state === 'done')

      if (checkpoint?.session !== session) {
        if (checkpoint?.filling && checkpoint.filling.phase !== 'done') {
          await failPass({
            filling: checkpoint.filling,
            error: 'The native session changed before the automatic pass completed',
          })
        }

        checkpoint = {
          session,
          armed: true,
          compaction: latest?.id,
        }

        const handled = state.historyMilestones?.some(pass => pass.kind === 'inscribe'
          && automaticInscribeInput({ id: pass.id }) && pass.parent === latest?.id)

        if (latest?.trigger === 'auto' && !handled) {
          checkpoint.missedCompaction = latest.id
        }

        save()
      }

      const before = JSON.stringify(checkpoint)
      const reading = readings.get(session)
      const outcome = entry.session.snapshot().outcome
      checkpoint.reading = {
        used: reading?.used ?? outcome?.usage?.used ?? checkpoint.reading?.used,
        window: reading?.window ?? outcome?.usage?.window ?? checkpoint.reading?.window,
      }

      if (outcome) {
        const messages = state.titanMessages ?? []
        checkpoint.normalTurn = outcome.inputIds.some(id => {
          const automatic = automaticInscribeInput({ id })
            || id.startsWith(`operation:manual:${AUTOMATIC_INSCRIBE_PREFIX}`)

          const message = messages.find(message => message.id === id)
          const fromOwner = message !== undefined && ownerActor({ actor: message.actor })

          return !automatic || fromOwner
        })
      }

      const fullness = reportedFullness({ reading: checkpoint.reading })
      const full = fullness !== undefined && fullness >= AUTOMATIC_INSCRIBE_FRACTION
      const nativeCompacted = latest !== undefined && latest.id !== checkpoint.compaction

      if (nativeCompacted) {
        checkpoint.compaction = latest.id

        if (checkpoint.filling && checkpoint.filling.phase !== 'done') {
          checkpoint.filling.observedCompaction = latest.id
        } else if (latest.trigger === 'auto') {
          checkpoint.missedCompaction = latest.id
        }
      }

      if (fullness !== undefined && !full && checkpoint.filling?.observedCompaction) {
        checkpoint.filling.compactedBelowThreshold = true
      }

      if (fullness !== undefined && !full && (!checkpoint.filling || checkpoint.filling.phase === 'done')) {
        checkpoint.armed = true
      }

      if (JSON.stringify(checkpoint) !== before) {
        save()
      }

      if (!mayRun({
        state,
        card,
        account: agent.account ?? null,
      })) {
        return
      }

      let filling = checkpoint.filling
      const pending = filling && filling.phase !== 'done'
      const missed = checkpoint.missedCompaction

      const standalone = state.historyMilestones?.findLast(pass => pass.kind === 'inscribe'
        && pass.state === 'finished' && !pass.parent)
      const compactedSincePass = standalone !== undefined && state.historyMilestones?.some(item =>
        item.kind === 'compaction' && item.seq > (standalone.receipts?.[0]?.seq ?? standalone.seq))

      if (!pending && standalone && !compactedSincePass && quiet({
        state,
        entry,
      })) {
        const id = `inscribe:${standalone.id}:compact`
        const delivered = titanDeliveryId({ message: { id } }) in state.eventIds

        if (!delivered) {
          await titan({
            id,
            actor: 'othrys',
            text: COMPACT_COMMAND,
          })

          return
        }
      }

      const nextFilling = checkpoint.armed && full && checkpoint.normalTurn !== false

      if (!pending && (missed || nextFilling) && quiet({
        state,
        entry,
      })) {
        const id = `${AUTOMATIC_INSCRIBE_PREFIX}${randomUUID()}`
        filling = {
          id,
          phase: 'inscribe',
          ask: `${id}:ask`,
          compact: `${id}:compact`,
        }

        if (missed) {
          filling.observedCompaction = missed
        }

        checkpoint.armed = false
        checkpoint.filling = filling
        delete checkpoint.missedCompaction
        save()
      }

      if (!filling || filling.phase === 'done') {
        return
      }

      await recordPass({
        filling,
        action: 'start',
      })
      state = loadTitan({ titanId }).state
      let pass = state.historyMilestones?.find(item => item.id === filling.id)
      const deliveryId = titanDeliveryId({ message: { id: filling.ask } })
      const asked = state.eventIds[deliveryId]

      if (asked !== undefined && filling.runningSince === undefined) {
        const delivery = readChanges({
          titanId,
          ids: [deliveryId],
        })[0]
        filling.runningSince = delivery?.at ?? at()
        save()
      }

      const expired = filling.runningSince !== undefined
        && Date.parse(at()) - Date.parse(filling.runningSince) >= AUTOMATIC_INSCRIBE_DEADLINE_MS

      if (filling.phase === 'inscribe' && pass?.state === 'started' && expired) {
        await recordPass({
          filling,
          action: 'fail',
          error: 'The automatic inscribe pass exceeded its deadline',
        })
        const through = pass.through
        const latestState = loadTitan({ titanId }).state
        const ownerJoined = latestState.titanMessages?.some(message => {
          const owner = ownerActor({ actor: message.actor })

          return owner && message.received && (latestState.eventIds[message.id] ?? 0) > through
        })
        const protectsOwner = ownerJoined || entry.turnHasOwnerInput === true
          || ownerInputWaiting({ state: latestState })
        const finished = latestState.historyMilestones?.some(item => item.id === filling.id
          && item.state === 'finished')

        if (!finished && !protectsOwner && entry.activity === 'working') {
          await sessionCommand({
            entry,
            command: {
              kind: 'interrupt',
              cancelQueued: false,
            },
          })
        }
      } else if (filling.phase === 'inscribe' && pass?.state === 'started' && asked !== undefined
        && quiet({
          state,
          entry,
        })) {
        await recordPass({
          filling,
          action: 'fail',
          error: 'Titan ended without finishing the automatic inscribe pass',
        })
      }

      state = loadTitan({ titanId }).state
      pass = state.historyMilestones?.find(item => item.id === filling.id)
      const elsewhere = compactionFromElsewhere({
        state,
        filling,
      })

      if (elsewhere && elsewhere !== filling.observedCompaction) {
        filling.observedCompaction = elsewhere
        save()
      }

      if (filling.phase === 'inscribe' && pass && pass.state !== 'started') {
        filling.phase = 'compact'
        save()
      }

      armDeadline({ filling })

      if (!quiet({
        state,
        entry,
      })) {
        return
      }

      if (filling.phase === 'inscribe') {
        const text = `<othrys-wake>Run the inscribe skill now: Othrys is saving this Titan before automatic compaction. First run "othrys titan inscribe start --titan ${titanId} --key ${filling.id} --json" to obtain the existing pass's numeric after and through fields. Use that receipt for the sweep bounds, and finish or fail with that exact key. If there is nothing lasting to save since its last successful sweep and no memory file is over its limit, finish at once without editing a file. Othrys compacts afterwards even if this pass fails. For this automatic pass, write nothing before or after the final ${QUIET_REPLY}; if an owner message joins, answer it normally. Owner messages join this turn immediately.</othrys-wake>`
        await titan({
          id: filling.ask,
          actor: 'othrys',
          text,
        })

        return
      }

      await compactOrComplete({
        record: checkpoint,
        filling,
        compacted: filling.observedCompaction ?? `manual:${filling.compact}`,
      })
    } finally {
      running = false

      if (recheck) {
        recheck = false
        background({
          name: 'automatic inscribe session change',
          run: reconcile,
        })
      }
    }
  }

  return {
    reconcile,
    close: () => clearTimeout(deadline),
  }
}
