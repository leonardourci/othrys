import { mayRun, stoppedByLimit } from '#pauses/gate.ts'
import { randomUUID } from 'node:crypto'
import { lstatSync, opendirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { log } from '#diagnostics/diagnostics.ts'
import { clip } from '#oracle/text.ts'
import type { AgentRef } from '#workers/model.ts'
import { REFUSED_ALARM_PREFIX, type Card, type WorkerLine } from '#tasks/model.ts'
import type { TitanState } from '#store/model.ts'
import { TITAN_CARD } from './identity.ts'
import { sessionId } from '#workers/session-attachments.ts'
import { sessionFolder } from '#workers/session-folder.ts'
import { hostedTitan } from './titan.ts'
import { queueUpdates } from './queue-updates.ts'
import { applyDecision } from '#store/decision.ts'
import { background } from '#app/background.ts'
import { loadTitan } from '#store/store.ts'
import { withWriter } from '#store/writer.ts'
import { seenAt } from '#workers/presence.ts'
import type { Live } from '#workers/hosting/host-types.ts'
import type { WakeReason } from './wake-reasons.ts'
import { showsThinking } from '#agents/providers.ts'
import { agentActivity, REFUSED_TURN, stoppedOnRequest } from '#workers/activity.ts'
import { readSettings, titanHidden } from '#settings/store.ts'
import { taskDone } from '#tasks/select.ts'
import { checksGreen, pendingChecks, ranChecks, readyForReview } from '#tasks/delivery/model.ts'
import { unwatchedPullRequests } from '#tasks/delivery/following.ts'
import { currentWorkerLine, owesReport } from '#messages/final-report.ts'
import { isParked, neverStarted } from '#tasks/card-status.ts'
import { WAIT_RECHECK_MS, declaredWaitDeadline, waitingOnOwner, waitClockText } from '#tasks/worker-wait.ts'

const MINUTE_MS = 60_000
const PENDING_CHECKS_RECHECK_MS = 20 * MINUTE_MS
const RUNNING_CHECKS_STALL_MS = 45 * MINUTE_MS
const UNSTARTED_CHECKS_STALL_MS = 180 * MINUTE_MS
const NO_CHECKS_AFTER_MS = 10 * MINUTE_MS
const CHECK_MS = 15_000
const STOPPED_MS = 30_000
const QUIET_MS = 4 * MINUTE_MS
const QUIET_WITHOUT_SIGNAL_MS = 15 * MINUTE_MS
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

type StallItem = WakeReason & {
  id: string
  card: string
  mainOnly?: boolean
}

function neverChecked({
  card,
  now,
}: {
  card: Card
  now: number
}): StallItem[] {
  return unwatchedPullRequests({ card }).flatMap(({
    url,
    state,
    draft,
    checks,
    linkedAt = '',
  }) => {
    const settled = state === 'open' && !draft && checks !== undefined
      && !ranChecks({ checks }) && pendingChecks({ checks }) === 0

    return settled && now - Date.parse(linkedAt) >= NO_CHECKS_AFTER_MS ? [
      {
        id: `no-checks:${card.id}:${url}`,
        card: card.id,
        kind: 'checks' as const,
        pullRequestUrl: url,
        detail: `${url} is open and GitHub ran no checks on it, and no worker watches it`,
      },
    ] : []
  })
}

export function createStallChecks({
  titanId,
  stallCheckDelay = CHECK_MS,
  busyDelay,
  now:clock=Date.now,
  live,
  closing,
  armWake,
}: {
  titanId:string
  stallCheckDelay?:number
  busyDelay:number
  now?():number
  live:Map<string,Live>
  closing():boolean
  armWake():void
}) {
  let checking = false

  const checkStalls = async () => {
    if (checking || closing()) {
      return
    }

    checking = true

    try {
      await observeStalls()
    } catch(error) {
      log({
        level:'error',
        operation:'stall check',
        titanId,
        error,
      })
    } finally {
      checking=false
    }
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
    const parked = isParked({ card }) || taskDone({ card })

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
        threshold: run.status === 'in_progress' ? RUNNING_CHECKS_STALL_MS : UNSTARTED_CHECKS_STALL_MS,
      })).find(run => run.since && now - Date.parse(run.since) >= run.threshold)
      const fallbackDue = !link.pendingWorkflows?.length
        && now - Date.parse(link.pendingChecksSince) >= PENDING_CHECKS_RECHECK_MS

      if (!overdue && !fallbackDue) {
        return []
      }

      let observation = `no-active-workflow:${link.checksHead ?? 'unknown'}:${link.pendingChecksSince}`

      if (overdue) {
        observation = overdue.status === 'in_progress'
          ? `workflow:${link.checksHead ?? 'unknown'}:${overdue.id}`
          : 'unstarted-workflow'
      }

      const detail = overdue
        ? `checks are still pending: workflow ${overdue.id} is ${overdue.status} after ${overdue.threshold / MINUTE_MS} minutes (${link.checks}). Inspect the workflow and nudge the worker.`
        : `checks are still pending after ${PENDING_CHECKS_RECHECK_MS / MINUTE_MS} minutes (${link.checks}). No active workflow was found. Inspect the checks and nudge the worker.`

      return [
        {
          id: `pending-checks:${card.id}:${link.url}:${observation}`,
          card: card.id,
          kind: 'checks',
          pullRequestUrl: link.url,
          detail: `${link.url} ${detail}`,
          mainOnly: true,
        },
      ]
    })

    if (!live.has(sessionId({ agent: card.agent })) && !sessionFolder({ card })) {
      return [
        ...pending,
        {
          id: `folder-gone:${card.id}:${card.agent.cwd}`,
          card: card.id,
          kind: 'stopped',
          detail: `the folder of its session, ${card.agent.cwd ?? 'never recorded'}, is gone, so no message reaches the worker. Make the folder again or start a fresh worker`,
        },
      ]
    }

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

    if (refusal) {
      return [
        {
          id: `${REFUSED_ALARM_PREFIX}${card.id}:${refusal.key}`,
          card: card.id,
          kind: 'stopped',
          detail: `the harness refused the turn: ${refusal.text}`,
        },
      ]
    }

    const latest = card.workerLog?.latest
    const current = currentWorkerLine({ card })
    const key = sessionId({ agent: card.agent })
    const entry = live.get(key)

    const waitsProperly = !owesReport({ card })

    if (waitsProperly && waitingOnOwner({
      card,
      line:current,
    })) {
      return []
    }

    if (current?.code === 'waiting') {
      const id = `wait:${card.id}:${current.at}:${current.gen}:${current.off}`

      return now >= declaredWaitDeadline({line:current}) ? [
        {
          id,
          card:card.id,
          kind:'wait recheck',
          detail:`the worker said "waiting: ${current.text}". Check once whether it can continue. ${waitClockText({
            line:current,
            now,
          })}`,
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

    const thinkingStarts = [...entry.thinking.values()]

    if (thinkingStarts.length) {
      const thinkingSince = Math.min(...thinkingStarts)
      const thinkingFor = now - thinkingSince

      if (thinkingFor >= busyDelay) {
        return quietStall({
          card,
          id: `stall:${card.id}:thinking:${thinkingSince}`,
          since: thinkingSince,
          now,
          detail: `the worker has been in one thinking step for ${Math.round(thinkingFor / 1000)} s`,
        })
      }
    }

    const agent = state.sessions?.[key]
    const seen = Math.max(
      agent ? seenAt({ session: agent }) : 0,
      entry.sentAt ?? 0,
      entry.heardAt ?? 0,
    )
    const signalsWork = showsThinking({ provider: card.agent.provider })
    const quietLimit = signalsWork ? QUIET_MS : QUIET_WITHOUT_SIGNAL_MS

    if (!seen || now - seen < quietLimit) {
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

    const stoppedLimit = stoppedOnRequest({ card }) ? QUIET_MS : STOPPED_MS

    if (!seen || now - seen < stoppedLimit) {
      return []
    }

    const stopped = latest
      ? `the worker stopped after "${latest.code}: ${latest.text}" without a done, needs-you, blocked or waiting line`
      : 'the worker stopped without writing to its worker.log'
    const reason = card.stopCause === 'failed' && card.turnError ? clip({
      text: card.turnError,
      size: 300,
    }) : undefined

    return [
      {
        id: `stopped:${card.id}:${seen}`,
        card: card.id,
        kind: 'stopped',
        detail: reason ? `${stopped}. The turn failed: ${reason}` : stopped,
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
      readyForReview({ link }) && checksGreen({ checks: link.checks }))

    if (allOpenPullRequestsReady) {
      return []
    }

    return [
      {
        id: `done:${card.id}:${latest.gen}:${latest.off}`,
        card: card.id,
        kind: 'no outcome',
        detail: `the worker said "done: ${latest.text}" and the task has no outcome yet`,
      },
    ]
  }

  // A message the worker never confirmed after its resends wakes Titan once; the server reports it each check.
  const unconfirmedReplies = new Map<string, Omit<StallItem, 'id'>>()

  const observeStalls = async () => {
    const state = loadTitan({titanId}).state
    const now = clock()

    if (closing() || !hostedTitan({state}) || titanHidden({titanId}) || !mayRun({
      state,
      account:null,
    })) {
      return
    }

    const recheck = readSettings({titanId}).settings.reviewMinutes * MINUTE_MS
    const checked = Object.values(state.cards).filter(card => card.id !== TITAN_CARD && card.agent?.host === 'othrys'
      && !card.hidden && !stoppedByLimit({ card }) && mayRun({
      state,
      card,
      account:null,
    }))
    const stalls = checked.flatMap(card => workerStalls({
      state,
      card:card as Card & {agent:AgentRef},
      now,
      recheck,
    }))

    const neverStartedCards = Object.values(state.cards).filter(card => card.id !== TITAN_CARD
      && card.links.length > 0 && !card.hidden && !taskDone({ card }) && neverStarted({ card }))
    stalls.push(...neverStartedCards.flatMap(card => neverChecked({
      card,
      now,
    })))

    const observed = new Map([
      ...checked,
      ...neverStartedCards,
    ].map(card => [
      card.id,
      card,
    ]))
    const unconfirmed = new Map(unconfirmedReplies)

    for (const note of state.contextNotes??[]) {
      if (note.episode?.startsWith('unconfirmed:') && note.task && note.wake) {
        unconfirmed.set(
          note.episode,
          {
            card:note.task,
            kind:note.wake.kind,
            detail:note.wake.detail,
          },
        )
      }
    }

    for (const [
      id,
      item,
    ] of unconfirmed) {
      const card=state.cards[item.card]

      if (!card || card.hidden || taskDone({card}) || !mayRun({
        state,
        card,
        account:null,
      })) {
        continue
      }

      observed.set(
        card.id,
        card,
      )
      const pending=card.replies?.some(reply=>`unconfirmed:${card.id}:${reply.id}`===id
        && reply.state==='delivery_unknown')

      if (pending) {
        stalls.push({
          ...item,
          id,
        })
      } else {
        unconfirmedReplies.delete(id)
      }
    }

    const notes = state.contextNotes ?? []
    const currentEpisodes = new Set(stalls.map(item => item.id))
    const checkedIds = new Set(observed.keys())
    const obsolete = notes.some(note => note.episode && checkedIds.has(note.task ?? '') && !currentEpisodes.has(note.episode))
    const fresh = stalls.filter(item => !notes.some(note => note.episode === item.id)
      && !state.processedUpdates?.[`episode:${item.id}`])

    if (fresh.length || obsolete) {
      await withWriter({
        titanId,
        fn:({writer}) => {
          const groups = new Map<string,StallItem[]>()

          for (const item of stalls) {
            groups.set(
              item.card,
              [
                ...groups.get(item.card) ?? [],
                item,
              ],
            )
          }

          for (const card of observed.values()) {
            const items = groups.get(card.id) ?? []

            const changed = items.some(item => fresh.includes(item))
            const cleared = notes.some(note => note.episode && note.task === card.id
              && !currentEpisodes.has(note.episode))

            if (!changed && !cleared) {
              continue
            }

            applyDecision({
              writer,
              decision: queueUpdates({
                state: writer.state,
                meta: {
                  id: randomUUID(),
                  at: new Date(now).toISOString(),
                },
                checked: [card.id],
                items: items.map(item => ({
                  card: card.id,
                  episode: item.id,
                  reason: {
                    card: card.id,
                    kind: item.kind,
                    detail: item.detail,
                    ...(item.pullRequestUrl ? { pullRequestUrl: item.pullRequestUrl } : {}),
                  },
                  checkOnce: item.kind === 'wait recheck',
                  mainOnly: item.mainOnly,
                })),
              }),
            })
          }
        },
      })
    }

    armWake()
  }

  const stallTimer = setInterval(
    () => background({
      name: 'worker stall check',
      run: checkStalls,
    }),
    stallCheckDelay,
  )
  stallTimer.unref()

  return {
    unconfirmedReplies,
    close: () => clearInterval(stallTimer),
  }
}
