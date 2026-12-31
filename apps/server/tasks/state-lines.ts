import { runningComputer } from '#computer/running.ts'
import { log } from '#diagnostics/diagnostics.ts'
import type { TitanEvent, TitanState } from '#store/model.ts'
import type { NativeHome } from '#store/native-home.ts'
import { tellTurn } from '#machines/tell-runs.ts'
import { titanFiles } from '#store/file-home.ts'
import { TITAN_CARD } from '#titan/identity.ts'
import { NOT_STARTED, RUNNING, stateChanges, type SavedStatus, type StateChange } from './state-changes.ts'
import { saveEndedTurn } from './ran-days.ts'
import { appendTimes, changeOf } from './times-file.ts'

type RunListener = ({
  titanId,
  at,
}: {
  titanId: string
  at: string
}) => void
const runListeners = new WeakMap<NativeHome, Set<RunListener>>()

export function watchTaskRuns({
  home,
  changed,
  closing,
}: {
  home: NativeHome
  changed: RunListener
  closing: AbortSignal
}) {
  const listeners = runListeners.get(home) ?? new Set<RunListener>()
  listeners.add(changed)
  runListeners.set(
    home,
    listeners,
  )
  closing.addEventListener(
    'abort',
    () => listeners.delete(changed),
    { once: true },
  )
}

const unsavedStatuses = new WeakMap<NativeHome, Map<string, SavedStatus>>()

const taskOf = ({ scope }: { scope: string }) => scope === TITAN_CARD ? undefined : scope

async function saveStateLine({
  home,
  titan,
  change: {
    scope,
    fact,
    previousAt,
    neverRanSince,
  },
}: {
  home: NativeHome
  titan: string
  change: StateChange
}): Promise<void> {
  const task = taskOf({ scope })
  await home.files.change({
    decide: () => [
      {
        titan,
        task,
        facts: [fact],
      },
    ],
  })

  if (fact.to === RUNNING) {
    tellTurn({
      titan,
      task: scope,
      from: fact.at,
    })
  } else if (fact.from === RUNNING && previousAt !== undefined) {
    runningComputer.service?.turnEnded({
      titanId: titan,
      task: scope,
    })
    tellTurn({
      titan,
      task: scope,
      from: previousAt,
      to: fact.at,
    })
    saveEndedTurn({
      turn: {
        titan,
        task: scope,
        from: Date.parse(previousAt),
        to: Date.parse(fact.at),
      },
    })
  }

  const dir = task === undefined ? titanFiles({
    home: home.path,
    titan,
  }) : home.files.locateTask({ task })?.dir
  const change = changeOf({ line: fact })

  if (dir) {
    appendTimes({
      dir,
      create: neverRanSince !== undefined,
      lines: neverRanSince === undefined ? [change] : [
        {
          state: NOT_STARTED,
          at: neverRanSince,
        },
        change,
      ],
    })
  }

  if (task && (fact.to === RUNNING || fact.from === RUNNING)) {
    for (const changed of runListeners.get(home) ?? []) {
      changed({
        titanId: titan,
        at: fact.at,
      })
    }
  }
}

export function queueStateLines({
  home,
  titan,
  before,
  after,
  events,
  movedIn,
}: {
  home: NativeHome
  titan: string
  before: TitanState
  after: TitanState
  events: readonly TitanEvent[]
  movedIn: ReadonlyMap<string, unknown>
}): void {
  const waiting = unsavedStatuses.get(home) ?? new Map<string, SavedStatus>()
  unsavedStatuses.set(
    home,
    waiting,
  )

  const saved = ({ scope }: { scope: string }) => home.files.saved({
    titan,
    task: taskOf({ scope }),
  })
  const key = ({ scope }: { scope: string }) => `${titan}/${scope}`
  const changes = stateChanges({
    before,
    after,
    events,
    openedAt: home.openedAt,
    saved: ({ scope }) => waiting.get(key({ scope })) ?? saved({ scope })?.value?.status,
  })

  for (const change of changes) {
    const { scope } = change
    const inLog = saved({ scope })

    if (!inLog || inLog.issue || movedIn.has(scope)) {
      continue
    }

    const { status } = change
    waiting.set(
      key({ scope }),
      status,
    )
    void saveStateLine({
      home,
      titan,
      change,
    }).catch(error => log({
      level: 'error',
      operation: 'task.state',
      titanId: titan,
      taskId: scope,
      error,
    }))
      .finally(() => {
        if (waiting.get(key({ scope })) === status) {
          waiting.delete(key({ scope }))
        }
      })
  }
}
