import { createScheduleClock } from '#schedules/clock.ts'
import { moveSavedBells } from '#schedules/saved-bells.ts'
import { watchSchedules } from '#schedules/changes.ts'
import { deliverNotifications, notificationDeadline } from '#notifications/delivery.ts'
import { watchNotifications } from '#notifications/notifications.service.ts'
import { nextRepoRefresh, REPO_STATE_POLL_MS } from '#github/repo-state-refresh.ts'
import { refreshRepoState } from '#github/repo-state.ts'
import { discoverPullRequests, discoverableTasks } from '#tasks/delivery/discover.ts'
import { ingestSpool } from '#hooks/ingest.ts'
import { startupGrowthCheck } from '#memory/growth.ts'
import { settleDone, settles } from '#projects/copies.ts'
import { readSettings } from '#settings/store.ts'
import type { createSourceRunner } from '#task-sources/runner.ts'
import { sourceDeadline } from '#task-sources/state.ts'
import { followSchedule } from '#tasks/delivery/follow-schedule.ts'
import { followPullRequests, followedLinks, needsPullRequestFollow } from '#tasks/delivery/follow.ts'
import { mergeGreenPullRequests } from '#tasks/delivery/auto-merge.ts'
import { endDueLoan, loanDeadline } from '#titan/agent-loan.ts'
import { resumeWaits, waitResumesPending, notifyWaitResumes } from '#tasks/resume-waits.ts'
import type { ReminderScheduler } from '#tasks/reminder-scheduler.ts'
import { createTaskCleanup } from '#tasks/cleanup.ts'
import { hideDone } from '#tasks/retention.ts'
import { doneDeadline } from '#tasks/retention-rules.ts'
import { advanceQueues } from '#workers/advance-queue.ts'
import { steeringToFollow } from '#messages/inbox-follow-up.ts'
import { followUpReplies, repliesToFollow } from '#messages/reply-retry.ts'
import { catchUpChat } from '#chat/log-capture.ts'
import { background } from './background.ts'
import { log } from '#diagnostics/diagnostics.ts'
import type { createHost } from '#workers/hosting/host.ts'
import type { TitanState } from '#store/model.ts'
import type { createServerWorkers } from '#workers/server-workers.ts'
import type { BackgroundWork } from '#workers/stop-wait.ts'

// How often replies a route could not confirm are checked for a resend.
const REPLY_POLL_MS = 30_000
const DISCOVERY_POLL_MS = 60_000
const SPOOL_RETRY_MS = 1000
const SPOOL_BATCH_MS = 500

type ServerWorkers = ReturnType<typeof createServerWorkers>

// The one coalesced scheduler tick of a mounted Titan: read the log, run what is due, and set the next wake.
export function createServerTick({
  titanId,
  state,
  closed,
  closing,
  pump,
  followDelay,
  queueDelay,
  spoolDelay = SPOOL_BATCH_MS,
  cleanupDelay,
  reminderScheduler,
  runWorker,
  triedResends,
  resendReply,
  agents,
  sources,
  recover,
}: {
  titanId: string
  state(): TitanState
  closed(): boolean
  closing: AbortSignal
  pump(): void
  followDelay: number
  queueDelay: number
  spoolDelay?: number
  cleanupDelay?: number
  reminderScheduler: ReminderScheduler
  runWorker: ServerWorkers['runWorker']
  triedResends: ServerWorkers['triedResends']
  resendReply: ServerWorkers['resendReply']
  agents(): Pick<ReturnType<typeof createHost>, 'unconfirmed'>
  sources(): ReturnType<typeof createSourceRunner>
  recover(): void | Promise<void>
}) {
  const active = () => !closed()
  const initialSpool = Promise.withResolvers<void>()
  background({
    name: 'chat log catch-up',
    run: () => catchUpChat({
      titanId,
      closed,
      initialSpool: initialSpool.promise,
      state,
    }),
    context: { titanId },
  })
  const discoveredAt = new Map<string, number>()
  const followingTasks = () => needsPullRequestFollow({ state: state() })
  const discoveringTasks = () => discoverableTasks({ state: state() }).length > 0
  const followChecks = followSchedule({ interval: followDelay })
  let expiryTimer: ReturnType<typeof setTimeout> | undefined
  let cancelLoan = () => {}
  let cancelSchedule = () => {}
  let queueRun: Promise<void> | undefined
  let queueCheckedAt = 0
  let queueNeedsRetry = false
  let discoveryRun: Promise<void> | undefined
  let repoStateRun: Promise<void> | undefined
  const repoDueAt = new Map<string, number>()
  const pendingRepo = () => repoStateRun ? undefined : nextRepoRefresh({
    state: state(),
    dueAt: repoDueAt,
  })
  let discoveryCheckedAt = 0
  let followRun: Promise<void> | undefined
  let settling: Promise<void> | undefined
  let startupCopySweepPending = true
  let followCheckedAt = 0
  let notificationRun: Promise<void> | undefined
  let replyRun: Promise<void> | undefined
  let replyCheckedAt = 0
  const waitResumeRetryAfter = new Map<string, number>()
  let scheduled = false
  let bellMove: Promise<void> | undefined
  let pass: Promise<void> | undefined
  let spoolDirty = true
  let spoolDrainDueAt = 0
  let spoolDrainRunning = false
  let spoolTimer: ReturnType<typeof setTimeout> | undefined
  let lastSuccessAt: string | undefined
  let lastSuccessSeq: number | undefined
  let lastFailureAt: string | undefined

  const kick = () => {
    if (closed() || scheduled) {
      return
    }

    scheduled = true

    const runDue = async () => {
      scheduled = false

      if (closed()) {
        return
      }

      let repliesPending = false

      try {
        if (!bellMove) {
          const completion = Promise.withResolvers<void>()
          bellMove = completion.promise
          background({
            name: 'move card bells',
            context: { titanId },
            run: async () => {
              try {
                await moveSavedBells({
                  titanId,
                  state: state(),
                  now: reminderScheduler.now(),
                })
              } finally {
                completion.resolve()
              }
            },
          })
        }

        await scheduleClock.check()

        if (spoolDirty && !spoolDrainRunning && Date.now() >= spoolDrainDueAt) {
          clearTimeout(spoolTimer)
          spoolTimer = undefined
          spoolDirty = false
          spoolDrainRunning = true
          spoolDrainDueAt = Date.now() + spoolDelay

          try {
            await ingestSpool({
              titanId,
              active,
            })
            initialSpool.resolve()
          } catch (error) {
            spoolDirty = true
            spoolDrainDueAt = Date.now() + SPOOL_RETRY_MS
            throw error
          } finally {
            spoolDrainRunning = false
          }
        }

        if (!notificationRun && (notificationDeadline({ titanId }) ?? Infinity) <= Date.now()) {
          const completion = Promise.withResolvers<void>()
          notificationRun = completion.promise
          background({
            name: 'notifications.deliver',
            context: { titanId },
            run: async () => {
              try {
                await deliverNotifications({
                  titanId,
                  closing,
                })
              } finally {
                notificationRun = undefined
                completion.resolve()
                kick()
              }
            },
          })
        }

        pump()
        await resumeWaits({
          titanId,
          state: state(),
        })
        pump()

        if (!queueRun && Date.now() - queueCheckedAt >= queueDelay) {
          queueCheckedAt = Date.now()
          queueRun = (async () => {
            try {
              queueNeedsRetry = await advanceQueues({
                titanId,
                active,
                state: state(),
              })
            } catch (error) {
              queueNeedsRetry = true
              log({
                level: 'error',
                operation: 'queue',
                error,
                titanId,
                eventSeq: state().seq,
              })
            } finally {
              queueRun = undefined
              kick()
            }
          })()
        }

        const discoveryDue = Date.now() - discoveryCheckedAt >= DISCOVERY_POLL_MS

        if (discoveringTasks() && !discoveryRun && discoveryDue) {
          discoveryCheckedAt = Date.now()
          discoveryRun = (async () => {
            try {
              await discoverPullRequests({
                titanId,
                interval: DISCOVERY_POLL_MS,
                checked: discoveredAt,
                active,
              })
            } catch (error) {
              log({
                level: 'error',
                operation: 'discover pull requests',
                error,
                titanId,
                eventSeq: state().seq,
              })
            } finally {
              discoveryRun = undefined
              kick()
            }
          })()
        }

        const refresh = pendingRepo()

        if (refresh && refresh.at <= Date.now() && !closed()) {
          repoDueAt.set(
            refresh.repository,
            Date.now() + REPO_STATE_POLL_MS,
          )
          repoStateRun = refreshRepoState({
            titanId,
            repository: refresh.repository,
            closed,
          }).finally(() => {
            repoStateRun = undefined
            kick()
          })
        }

        followChecks.prune({ links: followedLinks({ state: state() }) })
        const following = followingTasks()

        if (following && !followRun && Date.now() - followCheckedAt >= followDelay) {
          followCheckedAt = Date.now()
          followRun = (async () => {
            try {
              await followPullRequests({
                titanId,
                active,
                schedule: followChecks,
              })

              if (!closed()) {
                await mergeGreenPullRequests({ titanId })
              }
            } catch (error) {
              log({
                level: 'error',
                operation: 'follow',
                error,
                titanId,
                eventSeq: state().seq,
              })
            } finally {
              followRun = undefined
              kick()
            }
          })()
        }

        const replyCheckDue = Date.now() - replyCheckedAt >= REPLY_POLL_MS
        repliesPending = repliesToFollow({ state: state() }) || steeringToFollow({ state: state() })

        const waitResumes = waitResumesPending({
          state: state(),
          retryAfter: waitResumeRetryAfter,
        })

        if (!replyRun && repliesPending && (replyCheckDue || waitResumes)) {
          replyCheckedAt = Date.now()
          replyRun = (async () => {
            try {
              await notifyWaitResumes({
                titanId,
                retryAfter: waitResumeRetryAfter,
                retryDelay: REPLY_POLL_MS,
              })

              if (steeringToFollow({ state: state() })) {
                await runWorker({
                  args: [
                    'inbox-follow',
                    titanId,
                  ],
                })
              }

              if (closed()) {
                return
              }

              await followUpReplies({
                titanId,
                tried: triedResends,
                resend: resendReply,
                unconfirmed: agents().unconfirmed,
              })
            } catch (error) {
              if (!closed()) {
                log({
                  level: 'error',
                  operation: 'replies',
                  error,
                  titanId,
                  eventSeq: state().seq,
                })
              }
            } finally {
              replyRun = undefined
              kick()
            }
          })()
        }

        sources().reconcile()
        background({
          name: 'diagnostic reconcile',
          run: recover,
          context: {
            titanId,
            eventSeq: state().seq,
          },
        })
        background({
          name: 'startup growth',
          run: () => startupGrowthCheck({
            titanId,
            daily: true,
          }),
          context: {
            titanId,
            eventSeq: state().seq,
          },
        })
        await endDueLoan({
          titanId,
          at: new Date(reminderScheduler.now()).toISOString(),
          state: state(),
        })
        pump()
        const deadline = doneDeadline({
          state: state(),
          hours: readSettings().settings.doneAfterHours,
        })

        if (deadline !== undefined && deadline <= Date.now()) {
          await hideDone({ titanId })
          pump()
        }

        const settleDue = startupCopySweepPending
          || Object.values(state().cards).some(card => settles({ card }))

        if (!settling && settleDue) {
          const recheckKeptCopies = startupCopySweepPending

          startupCopySweepPending = false

          const settle = async () => {
            const startingSeq = state().seq

            try {
              await settleDone({
                titanId,
                recheckKeptCopies,
                active,
              })
            } catch (error) {
              log({
                level: 'error',
                operation: 'settling copies',
                error,
                titanId,
                eventSeq: state().seq,
              })

              return
            } finally {
              settling = undefined

              if (!closed()) {
                pump()

                if (state().seq > startingSeq) {
                  kick()
                }
              }
            }
          }

          settling = settle()
        }

        cleanup.start({ afterCopyCheck: settling })

        lastSuccessAt = new Date().toISOString()
        lastSuccessSeq = state().seq
      } catch (error) {
        lastFailureAt = new Date().toISOString()
        // A held lock or a damaged log; the next change retries.
        log({
          level: 'error',
          operation: 'scheduler tick',
          error,
          titanId,
        })
      } finally {
        clearTimeout(expiryTimer)
        cancelLoan()
        cancelSchedule()
        const scheduleAt = scheduleClock.deadline()

        if (scheduleAt !== undefined) {
          cancelSchedule = reminderScheduler.schedule({
            at: scheduleAt,
            fire: kick,
          })
        }

        const loanAt = loanDeadline({
          state: state(),
          now: reminderScheduler.now(),
        })

        if (loanAt !== undefined) {
          cancelLoan = reminderScheduler.schedule({
            at: loanAt,
            fire: kick,
          })
        }

        const deadlines = [
          notificationRun ? undefined : notificationDeadline({ titanId }),
          sourceDeadline({ state: state() }),
          sources().deadline(),
          cleanup.deadline(),
          doneDeadline({
            state: state(),
            hours: readSettings().settings.doneAfterHours,
          }),
          ...(!queueRun && (queueNeedsRetry || Object.values(state().cards).some(c => c.queue))
            ? [queueCheckedAt + queueDelay] : []),
        ]
          .filter((at): at is number => at !== undefined)

        if (spoolDirty && !spoolDrainRunning) {
          deadlines.push(spoolDrainDueAt)
        }

        if (!discoveryRun && discoveringTasks()) {
          deadlines.push(discoveryCheckedAt + DISCOVERY_POLL_MS)
        }

        const refresh = pendingRepo()

        if (refresh) {
          deadlines.push(refresh.at)
        }

        if (!followRun && followingTasks()) {
          deadlines.push(followCheckedAt + followDelay)
        }

        const replyFollowUpDue = !replyRun && repliesPending

        if (replyFollowUpDue) {
          deadlines.push(replyCheckedAt + REPLY_POLL_MS)
        }

        const deadline = deadlines.length ? Math.min(...deadlines) : undefined

        if (deadline !== undefined) {
          expiryTimer = setTimeout(
            kick,
            Math.max(
              100,
              Math.min(
                60_000,
                deadline - Date.now(),
              ),
            ),
          )
        }
      }
    }

    setImmediate(() => {
      pass = runDue()
    })
  }

  watchNotifications({
    titanId,
    changed: kick,
    closing,
  })

  const scheduleClock = createScheduleClock({
    titanId,
    now: reminderScheduler.now,
    changed: kick,
    closed,
  })
  watchSchedules({
    changed: kick,
    closing,
  })
  closing.addEventListener(
    'abort',
    () => cancelSchedule(),
    { once: true },
  )

  const cleanup = createTaskCleanup({
    titanId,
    state,
    changed: kick,
    closing,
    firstPassDelay: cleanupDelay,
  })

  return {
    spooled() {
      spoolDirty = true

      if (spoolDrainRunning) {
        return
      }

      const wait = spoolDrainDueAt - Date.now()

      if (wait <= 0) {
        kick()

        return
      }

      if (spoolTimer !== undefined) {
        return
      }

      spoolTimer = setTimeout(
        () => {
          spoolTimer = undefined
          kick()
        },
        wait,
      ).unref()
    },
    refreshLinks({
      task,
      restart,
    }: {
      task: string
      restart?: boolean
    }) {
      discoveredAt.delete(task)
      discoveryCheckedAt = 0
      followChecks.touch({
        task,
        restart,
      })
      followCheckedAt = 0
      kick()
    },
    health: () => ({
      lastSuccessAt,
      lastSuccessSeq,
      lastFailureAt,
    }),
    kick,
    running: (): BackgroundWork => ({
      scheduler: pass,
      'work queue': queueRun,
      'reply checks': replyRun,
      notifications: notificationRun,
      'card bells': bellMove,
      schedules: scheduleClock.running(),
      'pull request checks': followRun,
      'pull request discovery': discoveryRun,
      'repository refresh': repoStateRun,
      'copy cleanup': settling,
      'task folder cleanup': cleanup.current(),
    }),
    get expiryTimer() {
      return expiryTimer
    },
    get cancelLoan() {
      return cancelLoan
    },
  }
}
