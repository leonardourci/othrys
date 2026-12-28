import { mayRun, titanWaitsForAccount } from '#pauses/gate.ts'
import { background } from '#app/background.ts'
import { titanHidden } from '#settings/store.ts'
import type { Host, Live } from '#workers/hosting/host-types.ts'
import type { TitanState } from '#store/model.ts'
import { loadTitan } from '#store/store.ts'
import { helperBatch, helperReason } from '#routine-helper/route.ts'
import type { createRoutineHelper } from '#routine-helper/runner.ts'
import { activeHelperBatches } from '#routine-helper/state.ts'
import { INTERRUPTED } from '#workers/session-attachments.ts'
import { wasInterrupted } from '#workers/activity.ts'
import { othrysRunsTitan } from './titan.ts'
import { TITAN_CARD } from './identity.ts'
import type { ContextNote } from './context-notes.ts'
import { titanCandidate, withAccount } from './agent-choice.ts'
import { effectiveDispatch } from '#accounts/dispatch-config.ts'
import { accountOut, quietlyTryAccount } from '#accounts/account-waits.ts'
import { pendingWakeItems, wakeItemDue, wakeItemReservesTask } from './wake-items.ts'
import { currentWakeText, type QueuedUpdate, type TitanQueue } from './wakes.ts'

const FAILED_WAKE_MAX_MS = 10 * 60_000

const availableItems = ({state}:{state:TitanState}) =>
  pendingWakeItems({state}).filter(note => mayRun({
    state,
    card:state.cards[note.task ?? ''],
    account:null,
  }))

const leased = ({
  state,
  note,
}:{
  state:TitanState
  note:ContextNote
}) => wakeItemReservesTask({ note })
  && activeHelperBatches({state}).some(batch => note.task && batch.tasks.includes(note.task))

export function wakeQueue({
  state,
  reading: readingNotes,
}: {
  state: TitanState
  reading: ReadonlySet<string>
}): TitanQueue {
  const waiting: QueuedUpdate[] = []
  const reading: QueuedUpdate[] = []

  for (const note of availableItems({state})) {
    if (leased({
      state,
      note,
    })) {
      continue
    }

    const target = readingNotes.has(note.id) ? reading : waiting
    target.push({
      seq: note.seq,
      card: note.task ?? TITAN_CARD,
      kind: note.wake?.kind ?? 'report',
    })
  }

  return {
    waiting: [
      ...waiting,
      ...(state.upgrades ?? []).filter(operation => operation.state === 'queued').map(operation => ({
        seq: state.eventIds[`${operation.id}:hosted`] ?? state.seq,
        card: TITAN_CARD,
        kind: 'upgrade',
      })),
    ],
    reading,
  }
}

export function createWakeQueue({
  titanId,
  wakeDelay,
  live,
  queuedTitan,
  closing,
  queued,
  helper,
  helperPending,
  helperOpen,
  host,
}: {
  titanId:string
  wakeDelay:number
  live:Map<string,Live>
  queuedTitan:Set<string>
  closing():boolean
  queued():void
  helper:ReturnType<typeof createRoutineHelper>
  helperPending():boolean
  helperOpen({state}:{state:TitanState}):boolean
  host():Host
}) {
  let ready = false
  let failedTurns = 0
  let lastBackoffTurn: string | undefined
  let wakeTimer: ReturnType<typeof setTimeout> | undefined
  const mainTasks = new Set<string>()
  const readingNotes = new Set<string>()
  const wakeTasks = new Map<string,string[]>()
  const dueItems = ({state}:{state:TitanState}) =>
    availableItems({state}).filter(note => wakeItemDue({note}))

  const mayStartWake = ({ state }: { state: TitanState }) => {
    if (helperPending() || dueItems({ state }).some(note => note.wake?.kind !== 'started')) {
      return true
    }

    const card = state.cards[TITAN_CARD]

    return failedTurns === 0 && !wasInterrupted({ card })
      && !card?.attention.some(item => item.key === INTERRUPTED)
  }

  const routable = ({
    state,
    note,
  }: {
    state:TitanState
    note:ContextNote
  }) =>
    !note.mainOnly && !note.helper && !note.presented && !mainTasks.has(note.task ?? '')
    && !!note.task && helperReason({
      state,
      task:note.task,
      kind:note.wake?.kind ?? 'report',
    })

  const mainOnlyTasks = ({
    state,
    items,
  }: {
    state: TitanState
    items: ContextNote[]
  }) => new Set(items.filter(note => wakeItemReservesTask({ note }) && !routable({
    state,
    note,
  })).flatMap(note => note.task ?? []))

  const armWake = () => {
    if (!ready || closing() || wakeTimer) {
      return
    }

    const state = loadTitan({titanId}).state

    if (!dueItems({state}).length && !helperPending()) {
      return
    }

    wakeTimer = setTimeout(
      () => background({
        name:'Titan wake',
        run:fireWake,
        retry:armWake,
      }),
      failedTurns ? Math.min(
        wakeDelay * 4 ** failedTurns,
        FAILED_WAKE_MAX_MS,
      ) : wakeDelay,
    )
  }

  const offerUpdates = async ({state}:{state:TitanState}) => {
    if (!helperOpen({state}) || helper.busy()) {
      return
    }

    const due = dueItems({state})
    const mainOnly = mainOnlyTasks({
      state,
      items: due,
    })
    const candidates = due.filter(note => routable({
      state,
      note,
    }) && !mainOnly.has(note.task ?? '')
      && !leased({
        state,
        note,
      }))
    const batch = helperBatch({
      items:candidates.map((
        note,
        index,
      ) => ({
        task:note.task!,
        seq:index,
      })),
      prompt:({seqs}) => currentWakeText({
        state,
        notes:seqs.map(index => candidates[index]!),
        titanId,
      }),
    })

    if (!batch) {
      return
    }

    await helper.offer({
      tasks:batch.tasks,
      prompt:batch.text,
      seqs:batch.seqs.map(index => candidates[index]!.seq),
    })
  }

  const fireWake = async () => {
    wakeTimer = undefined
    const current = loadTitan({titanId}).state

    if (closing() || titanHidden({titanId}) || !othrysRunsTitan({state:current}) || !mayRun({
      state:current,
      account:null,
    })) {
      return
    }

    await offerUpdates({state:current})
    const state = loadTitan({titanId}).state
    const card = state.cards[TITAN_CARD]
    const session = state.config?.titan.session

    const titanInputWaitingForCompaction = card?.compaction?.inputs.some(input => input.route === 'titan')

    if (titanInputWaitingForCompaction) {
      armWake()

      return
    }

    if (closing() || titanHidden({titanId}) || !mayRun({
      state,
      account:null,
    }) || state.titanStatus?.state === 'down'
      || !failedTurns && (wasInterrupted({ card })
        || card?.attention.some(item => item.key === INTERRUPTED))
      || queuedTitan.size || session && live.get(session)?.activity === 'working') {
      return
    }

    const helperRunning = helperOpen({state}) && helper.busy()
    const pending = dueItems({state})
    const mainOnly = mainOnlyTasks({
      state,
      items: pending,
    })
    const due = pending.filter(note => !leased({
      state,
      note,
    })
      && (!helperRunning || !routable({
        state,
        note,
      }) || mainOnly.has(note.task ?? '')))

    if ((!due.length && !helperPending()) || !mayStartWake({ state })) {
      return
    }

    const id = `open-items:${state.seq}`
    const agent = withAccount({
      state,
      agent:titanCandidate({
        state,
        dispatch:effectiveDispatch().dispatch,
      }),
    })
    const refused = agent.account !== undefined && accountOut({
      account:agent.account,
      model:agent.model,
    })
    const messageGoesFirst = titanWaitsForAccount({ state })
    const waits = refused && (messageGoesFirst || !quietlyTryAccount({
      ...agent,
      titanId,
      task:TITAN_CARD,
      inputs:[id],
    }))

    if (waits) {
      return
    }

    wakeTasks.set(
      id,
      due.filter(note => wakeItemReservesTask({ note })).flatMap(note => note.task ?? []),
    )

    try {
      await host().titan({
        id,
        actor:'othrys',
        text:currentWakeText({
          state,
          titanId,
        }),
        wake:true,
      })
    } finally {
      wakeTasks.delete(id)
    }
  }

  const wake: Host['wake'] = () => {
    queued()
    armWake()
  }

  const queue: Host['queue'] = () => wakeQueue({
    state: loadTitan({titanId}).state,
    reading: readingNotes,
  })

  return {
    readingNotes,
    mainTasks,
    wakeTasks,
    armWake,
    wake,
    queue,
    startWakes: () => {
      ready = true
      armWake()
    },
    mayStartWake,
    turnOutcome: ({
      turn,
      failed,
    }: {
      turn?: string
      failed: boolean
    }) => {
      if (turn === undefined || turn !== lastBackoffTurn) {
        lastBackoffTurn = turn ?? lastBackoffTurn
        failedTurns = failed ? failedTurns + 1 : 0
      }
    },
    turnEnded: () => {
      mainTasks.clear()
      armWake()
    },
    close: () => clearTimeout(wakeTimer),
  }
}
