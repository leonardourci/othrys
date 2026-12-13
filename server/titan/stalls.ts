import { randomUUID } from 'node:crypto'
import { lstatSync, opendirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { recordContext } from './file-context.ts'
import { log } from '#core/diagnostics.ts'
import type { AgentRef } from '#workers/model.ts'
import { REFUSED_ALARM_PREFIX, type Card, type WorkerLine, type WorkerAlarm } from '#tasks/model.ts'
import type { TitanState } from '#core/model.ts'
import { TITAN_CARD } from './identity.ts'
import { contextReportStatus, isUpdate } from './context-notes.ts'
import { INTERRUPTED, sessionId } from '#workers/session-attachments.ts'
import { QUIET_REPLY, hostedTitan } from './titan.ts'
import { REPLY_RULES, sealed, wakeCursor, ownerWaitingText } from './wakes.ts'
import { background } from '#core/background.ts'
import { helperBatch, helperReason } from '#routine-helper/route.ts'
import { loadTitan } from '#core/store.ts'
import { withWriter } from '#core/writer.ts'
import { reasonLine } from './wake-reasons.ts'
import { seenAt } from '#workers/presence.ts'
import { wakeHandled } from '#routine-helper/state.ts'
import type { Live } from '#core/host-types.ts'
import type { createRoutineHelper } from '#routine-helper/runner.ts'
import type { WakeReason } from './wake-reasons.ts'
import { agentActivity, REFUSED_TURN } from '#workers/activity.ts'
import { readSettings, titanHidden } from '#settings/store.ts'
import { taskDone } from '#tasks/select.ts'
import { failedChecks, pendingChecks, ranChecks, readyForReview } from '#tasks/delivery/model.ts'
import { currentWorkerLine, owesReport, waitingUntil } from '#workers/final-report.ts'

const MINUTE_MS = 60_000
const HEARTBEAT_MAX_MS = 120 * MINUTE_MS
const PENDING_CHECKS_RECHECK_MS = 20 * MINUTE_MS
const RUNNING_CHECKS_STALL_MS = 45 * MINUTE_MS
const WAIT_RECHECK_MS = 4 * 60 * MINUTE_MS
const FIRST_DEEP_INSPECTION_ALARM = 3
const MAX_WRITE_SCAN_ENTRIES = 2000
const UNSCANNED_NAMES = new Set([
  '.git',
  'node_modules',
])
const UNAVAILABLE_ENTRY_CODES = new Set<unknown>([
  'EACCES',
  'EIO',
  'ELOOP',
  'ENOENT',
  'ENOTDIR',
  'EPERM',
  'ESTALE',
])

function folderEntryUnavailable({ error }: { error: unknown }): boolean {
  return error instanceof Error && 'code' in error && UNAVAILABLE_ENTRY_CODES.has(error.code)
}

function newestFolderWrite({ folder }: { folder: string }): number {
  let newest: number

  try {
    newest = statSync(folder).mtimeMs
  } catch (error) {
    if (folderEntryUnavailable({ error })) {
      return 0
    }

    throw error
  }

  const pending = [folder]
  let read = 0

  for (const directory of pending) {
    if (read >= MAX_WRITE_SCAN_ENTRIES) {
      break
    }

    try {
      const entries = opendirSync(directory)

      try {
        while (read < MAX_WRITE_SCAN_ENTRIES) {
          const entry = entries.readSync()

          if (!entry) {
            break
          }

          read++

          if (UNSCANNED_NAMES.has(entry.name)) {
            continue
          }

          const path = join(
            directory,
            entry.name,
          )

          try {
            const stat = lstatSync(path)
            newest = Math.max(
              newest,
              stat.mtimeMs,
            )

            if (stat.isDirectory()) {
              pending.push(path)
            }
          } catch (error) {
            if (!folderEntryUnavailable({ error })) {
              throw error
            }
          }
        }
      } finally {
        entries.closeSync()
      }
    } catch (error) {
      if (!folderEntryUnavailable({ error })) {
        throw error
      }
    }
  }

  return newest
}

function declaredWaitDeadline({ line }: { line: WorkerLine }): number {
  const declaredAt = Date.parse(line.at)
  const recheckBy = declaredAt + WAIT_RECHECK_MS

  return Math.min(
    waitingUntil({ line }) ?? recheckBy,
    recheckBy,
  )
}

export type StallItem = WakeReason & {
  id: string
  card: string
  fixedRepeatMs?: number
  seq?: number
  mainOnly?: boolean
}

export function heartbeatInterval({
  base,
  quiet,
}: {
  base: number
  quiet: number
}): number {
  return Math.min(
    base * 2 ** quiet,
    Math.max(
      HEARTBEAT_MAX_MS,
      base,
    ),
  )
}

// Stalled workers, ended waits and unconfirmed replies: the checks that wake Titan when nothing else would.
export function createStallChecks({
  titanId,
  stallDelay,
  busyDelay,
  stallRepeatMax,
  now: clock = Date.now,
  live,
  queuedTitan,
  closing,
  helper,
  helperOpen,
  routeUpdates,
  wakeMain,
  wakeStart,
  queuedSeqs,
}: {
  titanId: string
  stallDelay: number
  busyDelay: number
  stallRepeatMax: number
  now?(): number
  live: Map<string, Live>
  queuedTitan: Set<string>
  closing(): boolean
  helper: Pick<ReturnType<typeof createRoutineHelper>, 'busy' | 'offer'>
  helperOpen({ state }: { state: TitanState }): boolean
  routeUpdates({
    state,
    after,
  }: {
    state: TitanState
    after: number
  }): { mainOnly: Set<string> }
  wakeMain({
    id,
    text,
    tasks,
  }: {
    id: string
    text: string
    tasks: string[]
  }): unknown
  // Where Titan's checks start before its first recorded wake.
  wakeStart(): number | undefined
  queuedSeqs(): Set<number>
}) {
  let checking = false
  let beatAt = clock()
  let quietBeats = 0

  const heartbeat = ({
    state,
    now,
    base,
  }: {
    state: TitanState
    now: number
    base: number
  }): StallItem[] => {
    if (!base || now - beatAt < heartbeatInterval({
      base,
      quiet: quietBeats,
    })) {
      return []
    }

    beatAt = now
    const carried = queuedSeqs()
    const uncovered = (state.contextNotes ?? []).filter(note => isUpdate({ note })
      && !carried.has(note.seq) && contextReportStatus({
      note,
      state,
    }) === 'unhandled')

    if (!uncovered.length) {
      quietBeats++
    }

    return uncovered.map(note => ({
      id: `heartbeat:${note.id}:${now}`,
      card: note.task ?? TITAN_CARD,
      kind: 'uncovered',
      detail: `no finished turn has read record ${JSON.stringify(note.id)}`,
      seq: note.seq,
      mainOnly: note.mainOnly,
    }))
  }

  const checkStalls = async () => {
    if (checking) {
      return
    }

    checking = true

    try {
      return await wakeOnStall()
    } catch (error) {
      log({
        level: 'error',
        operation: 'stall check',
        titanId,
        error,
      })
    } finally {
      checking = false
    }
  }

  const lastDelivery = ({
    stall,
    card,
  }: {
    stall: StallItem
    card?: Card
  }) => {
    if (stall.kind !== 'stopped' && stall.kind !== 'wait recheck') {
      return stalled.get(stall.id)
    }

    const alarm = stall.id.startsWith(REFUSED_ALARM_PREFIX)
      ? card?.workerRefusalAlarm : card?.workerAlarm

    if (alarm?.alarm === stall.id) {
      return {
        at: Date.parse(alarm.at),
        count: alarm.count,
      }
    }

    const legacy = stall.kind === 'wait recheck' ? card?.workerLog?.rechecked : undefined

    return legacy ? {
      at: Date.parse(legacy.at),
      count: legacy.count,
    } : undefined
  }

  // A stall fired before is due again after the stall delay doubled per earlier alarm, up to stallRepeatMax.
  const stallDue = ({
    stall,
    now,
    card,
  }: {
    stall: StallItem
    now: number
    card?: Card
  }) => {
    const fired = lastDelivery({
      stall,
      card,
    })

    if (!fired) {
      return true
    }

    if (stall.fixedRepeatMs === 0) {
      return false
    }

    const repeatAfter = stall.fixedRepeatMs ?? Math.min(
      stallDelay * 2 ** fired.count,
      stallRepeatMax,
    )

    return now - fired.at >= repeatAfter
  }

  const workerStalls = ({
    state,
    card,
    now,
    recheck,
  }: {
    state: TitanState
    card: Card & { agent: AgentRef }
    now: number
    recheck: number
  }): StallItem[] => {
    const parked = card.hold || card.wait || card.queue || taskDone({ card })

    if (parked) {
      return []
    }

    const pending = card.links.flatMap<StallItem>(link => {
      if (link.kind !== 'github_pr' || link.state !== 'open' || !link.pendingChecksSince
        || link.checksVerificationUnavailable || link.workflowTimingUnavailable
        || pendingChecks({ checks: link.checks }) === 0) {
        return []
      }

      const overdue = link.pendingWorkflows?.map(run => ({
        ...run,
        threshold: run.status === 'in_progress' ? RUNNING_CHECKS_STALL_MS : PENDING_CHECKS_RECHECK_MS,
      })).find(run => run.since && now - Date.parse(run.since) >= run.threshold)
      const fallbackDue = !link.pendingWorkflows?.length
        && now - Date.parse(link.pendingChecksSince) >= PENDING_CHECKS_RECHECK_MS

      if (!overdue && !fallbackDue) {
        return []
      }

      const observation = overdue
        ? `workflow:${link.checksHead ?? 'unknown'}:${overdue.id}`
        : `no-active-workflow:${link.checksHead ?? 'unknown'}:${link.pendingChecksSince}`
      const detail = overdue
        ? `checks are still pending: workflow ${overdue.id} is ${overdue.status} after ${overdue.threshold / MINUTE_MS} minutes (${link.checks}). Inspect the workflow and nudge the worker.`
        : `checks are still pending after ${PENDING_CHECKS_RECHECK_MS / MINUTE_MS} minutes (${link.checks}). No active workflow was found. Inspect the checks and nudge the worker.`

      return [
        {
          id: `pending-checks:${card.id}:${link.url}:${observation}`,
          card: card.id,
          kind: 'checks',
          detail: `${link.url} ${detail}`,
          fixedRepeatMs: PENDING_CHECKS_RECHECK_MS,
          mainOnly: true,
        },
      ]
    })

    return [
      ...pending,
      ...workerProgressStalls({
        state,
        card,
        now,
        recheck,
      }),
    ]
  }

  const workerProgressStalls = ({
    state,
    card,
    now,
    recheck,
  }: {
    state: TitanState
    card: Card & { agent: AgentRef }
    now: number
    recheck: number
  }): StallItem[] => {
    const refusal = card.attention.find(item => item.key.startsWith(REFUSED_TURN))

    if (refusal && card.needsYou?.audience !== 'owner') {
      return [
        {
          id: `${REFUSED_ALARM_PREFIX}${card.id}:${refusal.key}`,
          card: card.id,
          kind: 'stopped',
          detail: `the harness refused the turn: ${refusal.text}`,
          fixedRepeatMs: 0,
        },
      ]
    }

    const latest = card.workerLog?.latest
    const current = currentWorkerLine({ card })
    const key = sessionId({ agent: card.agent })
    const entry = live.get(key)
    const working = entry?.activity === 'working' || agentActivity({
      card,
      cards: state.cards,
      sessions: state.sessions,
    }) === 'working'

    if (current?.code === 'waiting' && !working) {
      const id = `wait:${card.id}:${current.at}:${current.gen}:${current.off}`

      return now >= declaredWaitDeadline({ line: current }) ? [
        {
          id,
          card: card.id,
          kind: 'wait recheck',
          detail: `the worker said "waiting: ${current.text}" and has written nothing since. If it is idle, check whether foreground listeners stopped; nudge it to restore any that should still run even when owner feedback is pending.`,
          fixedRepeatMs: WAIT_RECHECK_MS,
        },
      ] : []
    }

    if (entry?.activity !== 'working') {
      if (latest && current?.code === 'done') {
        return doneWithoutOutcome({
          card,
          latest,
          recheck,
          now,
        })
      }

      return stoppedWithoutReport({
        state,
        card,
        latest,
        now,
      })
    }

    const toolStarts = [...entry.tools.values()]

    if (toolStarts.length) {
      const busySince = Math.min(...toolStarts)
      const busyFor = now - busySince

      if (busyFor < busyDelay) {
        return []
      }

      return quietStall({
        card,
        id: `stall:${card.id}:tool:${busySince}`,
        since: busySince,
        now,
        detail: `the worker has been inside one tool call for ${Math.round(busyFor / 1000)} s`,
      })
    }

    const agent = state.sessions?.[key]
    const seen = Math.max(
      agent ? seenAt({ session: agent }) : 0,
      entry.sentAt ?? 0,
    )

    if (!seen || now - seen < stallDelay) {
      return []
    }

    return quietStall({
      card,
      id: `stall:${card.id}:${seen}`,
      since: seen,
      now,
      detail: `the worker has been working with no sign of life for ${Math.round((now - seen) / 1000)} s`,
    })
  }

  const quietStall = ({
    card,
    id,
    since,
    now,
    detail,
  }: {
    card: Card & { agent: AgentRef }
    id: string
    since: number
    now: number
    detail: string
  }): StallItem[] => {
    const stall: StallItem = {
      id,
      card: card.id,
      kind: 'quiet',
      detail,
    }

    if (!stallDue({
      stall,
      now,
    })) {
      return []
    }

    const folder = card.agent.cwd ?? card.folder
    const writtenAt = folder ? newestFolderWrite({ folder }) : 0

    if (writtenAt <= since) {
      return [stall]
    }

    if (now - since < WAIT_RECHECK_MS) {
      return []
    }

    const secondsSinceWrite = Math.round(Math.max(
      0,
      now - writtenAt,
    ) / 1000)
    stall.detail += `; its folder was last written ${secondsSinceWrite} s ago`

    return [stall]
  }

  const stoppedWithoutReport = ({
    state,
    card,
    latest,
    now,
  }: {
    state: TitanState
    card: Card & { agent: AgentRef }
    latest?: WorkerLine
    now: number
  }): StallItem[] => {
    const activity = agentActivity({
      card,
      cards: state.cards,
      sessions: state.sessions,
    })

    if (activity === 'working' || !owesReport({ card })) {
      return []
    }

    const seen = Date.parse(card.turnEndedAt ?? card.turnStartedAt ?? card.launch?.at ?? card.createdAt ?? '')

    if (!seen || now - seen < stallDelay) {
      return []
    }

    return [
      {
        id: `stopped:${card.id}:${seen}`,
        card: card.id,
        kind: 'stopped',
        detail: latest
          ? `the worker stopped after "${latest.code}: ${latest.text}" without a done, needs-you, blocked or waiting line`
          : 'the worker stopped without writing to its worker.log',
        fixedRepeatMs: 10 * MINUTE_MS,
      },
    ]
  }

  const doneWithoutOutcome = ({
    card,
    latest,
    recheck,
    now,
  }: {
    card: Card
    latest: WorkerLine
    recheck: number
    now: number
  }): StallItem[] => {
    if (card.outcome || !recheck) {
      return []
    }

    const reviewDue = now - Date.parse(latest.at) >= recheck

    if (!reviewDue) {
      return []
    }

    const openPullRequests = card.links.filter(link =>
      link.kind === 'github_pr' && link.state === 'open')
    const allOpenPullRequestsReady = openPullRequests.length > 0 && openPullRequests.every(link =>
      readyForReview({ link })
      && ranChecks({ checks: link.checks }) && failedChecks({ checks: link.checks }) === 0
      && pendingChecks({ checks: link.checks }) === 0)

    if (allOpenPullRequestsReady) {
      return []
    }

    return [
      {
        id: `done:${card.id}:${latest.gen}:${latest.off}`,
        card: card.id,
        kind: 'no outcome',
        detail: `the worker said "done: ${latest.text}" and the task has no outcome yet`,
        fixedRepeatMs: recheck,
      },
    ]
  }

  // A message the worker never confirmed after its resends wakes Titan once; the server reports it each check.
  const unconfirmedReplies = new Map<string, Omit<StallItem, 'id'>>()

  const missingReplies = ({ state }: { state: TitanState }): StallItem[] => {
    for (const id of unconfirmedReplies.keys()) {
      if (wakeHandled({
        state,
        id,
      })) {
        unconfirmedReplies.delete(id)
      }
    }

    return [...unconfirmedReplies].map(([
      id,
      item,
    ]) => ({
      id,
      ...item,
    }))
  }

  const wakeOnStall = async () => {
    const state = loadTitan({ titanId }).state
    const titanCard = state.cards[TITAN_CARD]
    const session = state.config?.titan.session

    const now = clock()

    if (closing() || !hostedTitan({ state }) || titanHidden({ titanId })) {
      return
    }

    const titanUnavailable = state.titanStatus?.state === 'down' || queuedTitan.size > 0
      || (titanCard?.sessionActivity ?? titanCard?.activity) === 'interrupted'
      || titanCard?.attention.some(a => a.key === INTERRUPTED)
      || (session && live.get(session)?.activity === 'working')
    const recheck = readSettings({ titanId }).settings.reviewMinutes * MINUTE_MS
    const stalls = Object.values(state.cards).flatMap(card => {
      const pendingOwner = !taskDone({ card }) && card.needsYou?.audience === 'owner' ? card.needsYou : undefined

      const ownerWait: StallItem[] = pendingOwner
        && now - Date.parse(pendingOwner.at) >= WAIT_RECHECK_MS ? [
          {
            id: `owner-wait:${card.id}:${pendingOwner.id}`,
            card: card.id,
            kind: 'owner wait',
            detail: 'its latest message to the owner is unanswered',
            fixedRepeatMs: WAIT_RECHECK_MS,
            mainOnly: true,
          },
        ] : []

      if (card.id === TITAN_CARD || !card.agent) {
        return ownerWait
      }

      const worker = card as Card & { agent: AgentRef }

      if (card.agent.host !== 'othrys') {
        return ownerWait
      }

      return [
        ...ownerWait,
        ...workerStalls({
          state,
          card: worker,
          now,
          recheck,
        }),
      ]
    })
      .filter(stall => stall.kind === 'quiet' || stallDue({
        stall,
        now,
        card: state.cards[stall.card],
      }))
    const unconfirmed = missingReplies({ state }).filter(reply => !stalled.has(reply.id))

    if (stalls.length || unconfirmed.length) {
      quietBeats = 0
    }

    const uncovered = titanUnavailable ? [] : heartbeat({
      state,
      now,
      base: recheck,
    })
    const fired = [
      ...stalls,
      ...unconfirmed,
      ...uncovered,
    ].map(item => ({
      ...item,
      count: (lastDelivery({
        stall: item,
        card: state.cards[item.card],
      })?.count ?? 0) + 1,
      reset: state.cards[item.card]?.workerAlarmReset ?? '',
    }))

    if (!fired.length) {
      return
    }

    type Delivery = (typeof fired)[number]

    const alarm = ({ stall }: { stall: Delivery }) => {
      const { count } = stall

      if (count === 1 && stall.kind !== 'stopped') {
        return stall.detail
      }

      const deep = (stall.kind === 'quiet' || stall.kind === 'stopped') && count >= FIRST_DEEP_INSPECTION_ALARM
        ? '; read its transcript and check its processes before nudging it again'
        : ''

      return `${stall.detail} (alarm ${count}${deep})`
    }

    const delivered = async ({ items }: { items: Delivery[] }) => {
      const at = clock()

      for (const item of items) {
        const { count } = item

        if (item.kind === 'stopped' || item.kind === 'wait recheck') {
          const kind = item.kind === 'stopped' ? 'stopped' : 'wait-lapsed'
          const data: Omit<WorkerAlarm, 'at'> = {
            alarm: item.id,
            kind,
            count,
            detail: item.detail ?? '',
          }

          if (item.kind === 'stopped' && !item.id.startsWith(REFUSED_ALARM_PREFIX)) {
            data.reset = item.reset
          }

          // A crash between delivery and this write may repeat the alarm.
          await withWriter({
            titanId,
            fn: ({ writer }) => writer.append({
              event: {
                v: 1,
                seq: writer.state.seq + 1,
                id: randomUUID(),
                at: new Date(at).toISOString(),
                cardId: item.card,
                actor: 'othrys',
                type: 'task.worker-alarm',
                data,
              },
            }),
          })
        } else {
          stalled.set(
            item.id,
            {
              count,
              at,
            },
          )
        }
      }
    }

    const after = wakeCursor({
      state,
      fallback: wakeStart() ?? 0,
    })
    const stallText = ({
      items,
    }: {
      items: Delivery[]
    }) => `<othrys-wake>Why you are woken:\n${items.map(item => sealed({
      text: reasonLine({
        state,
        card: item.card,
        kind: item.kind,
        detail: alarm({ stall: item }),
      }),
    })).join('\n')}\n${ownerWaitingText({ state })}\n${recordContext({ titanId })} Its requests and agents show what waits. If it waits on the owner, tell them in one line of reply text unless an earlier reply or its task message already did. Otherwise answer what unambiguously fulfills the owner's accepted ask, escalate an unsettled choice, or nudge the worker. Reply only ${QUIET_REPLY} when it has already cleared or the owner was already told.\n${REPLY_RULES}</othrys-wake>`
    const mainOnly = new Set([
      ...routeUpdates({
        state,
        after,
      }).mainOnly,
      TITAN_CARD,
      ...fired.filter(item => item.mainOnly || !helperReason({
        state,
        task: item.card,
        kind: item.kind,
      })).map(item => item.card),
    ])
    const routine = fired.filter(item => !mainOnly.has(item.card))
    const helperAvailable = helperOpen({ state }) && !helper.busy()
    const batch = helperAvailable ? helperBatch({
      items: routine.map((
        item,
        index,
      ) => ({
        task: item.card,
        seq: index,
      })),
      prompt: ({ seqs }) => stallText({
        items: seqs.map(index => routine[index]!),
      }),
    }) : undefined
    const offered = batch?.seqs.map(index => routine[index]!) ?? []

    const accepted = batch && await helper.offer({
      tasks: batch.tasks,
      prompt: batch.text,
      seqs: offered.flatMap(item => item.seq ?? []),
      once: offered.filter(item => item.kind === 'not confirmed').map(item => item.id),
    })

    if (accepted) {
      await delivered({ items: offered })
    }

    const rest = fired.filter(item => {
      if (mainOnly.has(item.card) || !helperOpen({ state })) {
        return true
      }

      const workerRecheck = item.kind === 'stopped' || item.kind === 'wait recheck'
        || item.kind === 'uncovered'

      return workerRecheck && (!helperAvailable || (offered.includes(item) && !accepted))
    })

    if (titanUnavailable || !rest.length || titanHidden({ titanId })) {
      return
    }

    await wakeMain({
      id: `stall:${randomUUID()}`,
      text: stallText({ items: rest }),
      tasks: rest.map(item => item.card),
    })
    await delivered({ items: rest })
  }

  // Each stall or wait fired so far: how many times, and when last.
  const stalled = new Map<string, {
    count: number
    at: number
  }>()

  const stallTimer = setInterval(
    () => background({
      name: 'worker stall check',
      run: checkStalls,
    }),
    Math.min(
      stallDelay / 4,
      15_000,
    ),
  )
  stallTimer.unref()

  return {
    unconfirmedReplies,
    woke: () => {
      beatAt = clock()
      quietBeats = 0
    },
    close: () => clearInterval(stallTimer),
  }
}
