import { schedulePage } from '#schedules/schedules.service.ts'
import { migrateTaskOrder } from '#tasks/order-migration.ts'
import type { TitanEvent, TitanState } from '#store/model.ts'
import { startupPhase } from '#diagnostics/startup.ts'
import { isSavedStateOutput } from '#tasks/card-files.ts'
import { draftsDir, readDrafts } from '#chat/drafts/files.ts'
import { discoverableTasks } from '#tasks/delivery/discover.ts'
import { followWorkerLogs } from '#messages/worker-log.ts'
import { captureCpuProfile } from '#diagnostics/cpu-profile.ts'
import { followGit } from '#tasks/delivery/follow-git.ts'
import { findCard } from '#tasks/push-rules.ts'
import { FOLLOW_POLL_MS, followedLinks } from '#tasks/delivery/follow.ts'
import { QUEUE_POLL_MS } from '#workers/queue.ts'
import { createSourceRunner } from '#task-sources/runner.ts'
import { systemReminderScheduler, type ReminderScheduler } from '#tasks/reminder-scheduler.ts'
import { createLatestFeed } from '#connection/latest-feed.ts'
import { createServerClients } from '#connection/server-clients.ts'
import { createCatalog } from '#connection/commands/catalog.ts'
import { createServerCommands } from '#connection/commands/dispatch.ts'
import { createServerRoutes } from '#connection/server-routes.ts'
import { createServerTick } from './server-tick.ts'
import { createThreadSubscriptions } from '#connection/thread-subscriptions.ts'
import type { CatalogLocations } from '#chat/transcripts-catalog.ts'
import { createCatalogIndex } from '#chat/transcripts-catalog-index.ts'
import { createFileIndex } from '#projects/file-index.ts'
import { wakeReasons } from '#titan/wake-log.ts'
import { rmSync } from 'node:fs'
import { watchPath, type PathWatch } from '#store/watch.ts'
import { reduce } from '#store/reducer.ts'
import { titanDir } from '#store/home-migration.ts'
import { heldTitan, holdTitan, loadTitan } from '#store/store.ts'
import { keepNativeHomeClosed } from '#store/native-home.ts'
import { waitForWork } from '#workers/stop-wait.ts'
import { catchUpSpend } from '#accounts/usage.service.ts'
import { createPageDispatch } from '#accounts/page-dispatch.ts'
import { readChanges } from '#store/event-log.ts'
import { createDiagnosticRecovery } from '#diagnostics/recovery.ts'
import { background } from './background.ts'
import { log } from '#diagnostics/diagnostics.ts'
import { spoolWrite } from '#store/spool.ts'
import { privateDir, spoolDir } from '#store/storage.ts'
import { titanIdentity, localToken, offerHost, socketPath } from './server-state.ts'
import { hostRequest } from '#workers/hosting/host-request.ts'
import { pendingNotices } from '#titan/notices.ts'
import { createHost, type QueryFn } from '#workers/hosting/host.ts'
import type { SpawnCodex } from '#agents/codex.ts'
import type { SpawnPi } from '#agents/pi.ts'
import type { RunnerConnection } from '#runner/connection.ts'
import { createServerWorkers } from '#workers/server-workers.ts'
import { type TitanClient, type TitanSubscription, type MountedTitan } from '#connection/server-transport.ts'
import { buildId } from '#connection/server-http.ts'
import { listenIngest } from '#hooks/socket.ts'
import { healthFacts } from '#diagnostics/health.ts'
import { DEBUG_LIMIT, DEBUG_MAX } from '#diagnostics/timeline.ts'
import { TitanError } from '#store/errors.ts'
import { dropCopyLeases } from '#routine-helper/leases.ts'
import { pageInterest, parsePage } from '#connection/page-cli.ts'
import { pageStateCopies } from '#connection/page-state.ts'
import { createReviewedCardsKeepingIdentity } from '#deslop/page-reviews.ts'

export const RETRY_MS = 60_000
export const UPGRADE_CHECK_MS = 24 * 60 * 60_000
export const UPGRADE_RECHECK_MS = 5 * 60_000
export const CREATION_POLL_MS = 1000

export interface TitanMountOptions {
  catalogLocations?: CatalogLocations
  query?: QueryFn
  spawnCodex?: SpawnCodex
  spawnPi?: SpawnPi
  runner?(): Pick<RunnerConnection, 'open' | 'claim' | 'takeOver' | 'left'> | undefined
  wakeDelay?: number
  stallCheckDelay?: number
  busyDelay?: number
  idleDelay?: number
  compactionDelay?: number
  retryDelays?: number[]
  followDelay?: number
  queueDelay?: number
  spoolDelay?: number
  cleanupDelay?: number
  quietLogDelay?: number
  stopGrace?: number
  recoveryPause?: number
  reminderScheduler?: ReminderScheduler
  stallNow?({ titanId }: { titanId: string }): number
  upgradeRoot?: string
  restart?(): void | Promise<void>
  keepHelperOff?: boolean
}

export async function mountOwnedTitan({
  titanId,
  url,
  options,
  open,
  titansChanged,
  factsChanged,
}: {
  titanId: string
  url: string
  options: TitanMountOptions
  open({ id }: { id: string }): Promise<string>
  titansChanged(): void
  factsChanged({
    titanId,
    events,
  }: {
    titanId: string
    events: readonly TitanEvent[]
  }): void
}): Promise<MountedTitan> {
  const {
    catalogLocations,
    query,
    spawnCodex,
    spawnPi,
    runner,
    wakeDelay,
    stallCheckDelay,
    busyDelay,
    idleDelay,
    compactionDelay,
    retryDelays,
    followDelay = FOLLOW_POLL_MS,
    queueDelay = QUEUE_POLL_MS,
    spoolDelay,
    cleanupDelay,
    quietLogDelay,
    stopGrace,
    recoveryPause,
    stallNow,
    reminderScheduler = systemReminderScheduler,
    upgradeRoot,
    restart,
    keepHelperOff,
  } = options
  let failedRelease: (() => Promise<void>) | undefined

  try {
    let permanentClose: Promise<void> | undefined
    const closing = new AbortController()
    const closed = () => closing.signal.aborted
    let recovered = false
    let notifyChange = (): void => {}

    const dir = titanDir({ titanId })
    const held = startupPhase({
      name: 'titan.hold',
      titanId,
    })
    const releaseHold = await holdTitan({
      titanId,
      changed: () => notifyChange(),
    })
    failedRelease = releaseHold
    held()
    await migrateTaskOrder({ titanId })
    const setup = startupPhase({
      name: 'titan.setup',
      titanId,
    })
    privateDir({ dir: spoolDir({ dir }) })
    const token = Buffer.from(localToken())
    const identity = titanIdentity({ titanId })
    dropCopyLeases({ titanId })
    let { state } = loadTitan({ titanId })
    readChanges({
      titanId,
      after: state.seq,
    })
    let handledThrough = state.seq
    const catalogIndex = createCatalogIndex({ locations: catalogLocations })
    const fileIndex = createFileIndex()
    const {
      threadSubscriptions,
      retainThreads,
      subscriptionMap,
      threadTimers,
      liveThreadTimers,
      retireThreadClient,
      refreshLiveThread,
      refreshThread,
      threadPage,
      threadEntries,
      bindThread,
    } = createThreadSubscriptions({
      titanId,
      state: () => loadTitan({ titanId }).state,
      closed,
      send: ({
        ws,
        message,
      }) => send({
        ws,
        message,
      }),
      agents: () => agents,
    })

    const tabs = createServerClients({
      titanId,
      state: () => state,
      agents: () => agents,
      threadSubscriptions,
      bindThread,
      refreshThread,
      feed: () => feed,
    })
    const {
      clients,
      send,
      queue,
      sendLatest,
      broadcast,
      spend,
    } = tabs

    const queueReconcile = ({
      name,
      run,
    }: {
      name: string
      run({ state }: { state: TitanState }): unknown
    }) => {
      let pending = false

      const schedule = () => {
        if (closed() || pending) {
          return
        }

        pending = true
        background({
          name,
          run: async () => {
            const observed = state

            try {
              if (!closed()) {
                await run({ state: observed })
              }
            } finally {
              pending = false

              if (observed !== state) {
                schedule()
              }
            }
          },
        })
      }

      return schedule
    }

    const dispatchView = createPageDispatch({
      titanId,
      changed: titansChanged,
    })
    const reconcileAgents = queueReconcile({
      name: 'reconcile agents',
      run: ({ state }) => recovered ? agents.reconcile({ state }) : undefined,
    })
    const reconcileRefs = queueReconcile({
      name: 'follow git refs',
      run: ({ state }) => gitFollow.reconcile({ state }),
    })
    const reconcileReports = queueReconcile({
      name: 'follow worker logs',
      run: ({ state }) => workerLogs.reconcile({ state }),
    })

    const reconcileWatchers = () => {
      reconcileAgents()
      reconcileRefs()
      reconcileReports()
    }

    const reload = () => {
      ({ state } = loadTitan({ titanId }))
      handledThrough = state.seq

      reconcileWatchers()

      for (const ws of clients) {
        sendLatest({ ws })
      }

      touchLatest({ ids: Object.keys(state.cards) })
      titansChanged()
    }

    const feed = createLatestFeed({
      state: () => state,
      closed,
      clients,
      send,
      threadSubscriptions,
      refreshThread,
      refreshLiveThread,
      agents: () => agents,
      spend,
    })
    const {
      folders,
      transcripts,
      transcriptPolls,
      touchLatest,
      streamed,
    } = feed

    const observedWork = new Map<string, boolean>(Object.entries(state.cards).map(([
      task,
      card,
    ]) => [
      task,
      (card.sessionActivity ?? card.activity) === 'working',
    ]))

    const workChanged = ({ task }: { task: string }) => {
      const card = state.cards[task]
      const working = (card?.sessionActivity ?? card?.activity) === 'working'
      const changed = observedWork.get(task) !== working
      observedWork.set(
        task,
        working,
      )

      return changed
    }

    const pump = () => {
      const read = readChanges({
        titanId,
        after: handledThrough,
      })
      factsChanged({
        titanId,
        events: read,
      })

      const live = heldTitan({ titanId })

      if (live) {
        state = live.state
      }

      for (const event of read) {
        if (live) {
          if (event.seq > state.seq) {
            return reload()
          }
        } else if (event.seq !== state.seq + 1) {
          return reload()
        } else {
          state = reduce({
            state,
            event,
          })
        }

        const discoveredLink = event.type === 'card.linked' && event.data.before === null
        && event.data.after?.src === 'branch'
        const linkedByOthers = event.type === 'card.linked' && (event.actor !== 'othrys' || discoveredLink)
        const changedTask = event.cardId
        const activityChanged = workChanged({ task: changedTask })

        const discoveryChanged = [
          'task.copy',
          'task.launched',
          'task.session',
          'task.worker-line',
        ].includes(event.type)

        if (linkedByOthers || activityChanged || discoveryChanged) {
          tick.refreshLinks({ task: changedTask })
        }

        if (event.type === 'titan.project') {
          background({
            name: 'catalog warmup',
            context: { titanId },
            run: warmCatalog,
          })
        }

        broadcast({ event })
        touchLatest({ ids: [changedTask] })

        const reasons = wakeReasons({
          titanId,
          state,
          events: [event],
        })

        if (reasons.length || pendingNotices({ state }).length) {
          agents.wake()
        }
      }

      handledThrough = read.at(-1)?.seq ?? handledThrough

      if (live) {
        live.pending = live.pending.filter(event => event.seq > handledThrough)
      }

      titansChanged()

      reconcileWatchers()
    }

    const {
      startWorker,
      runWorker,
      joinWorkers,
      triedResends,
      resendReply,
    } = createServerWorkers({
      titanId,
      closed,
    })
    const tick = createServerTick({
      titanId,
      state: () => state,
      closed: () => closed() || !recovered,
      closing: closing.signal,
      pump,
      followDelay,
      queueDelay,
      spoolDelay,
      cleanupDelay,
      reminderScheduler,
      runWorker,
      triedResends,
      resendReply,
      agents: () => agents,
      sources: () => sources,
      recover: async () => await recovery.reconcile(),
    })
    const workerLogs = followWorkerLogs({
      titanId,
      changed: tick.kick,
      quietDelay: quietLogDelay,
    })
    const gitFollow = followGit({ changed: tick.refreshLinks })
    const { kick } = tick
    notifyChange = kick
    reconcileWatchers()

    const agents = createHost({
      titanId,
      query,
      spawnCodex,
      spawnPi,
      runner,
      wakeDelay,
      wakeClock: reminderScheduler,
      stallCheckDelay,
      busyDelay,
      idleDelay,
      stopGrace,
      stallNow,
      compactionDelay,
      retryDelays,
      upgradeRoot,
      restart,
      keepHelperOff,
      changed: () => kick(),
      queued: kick,
      streamed,
      usageChanged: () => spend.count(),
    })
    catchUpSpend({
      titan: titanId,
      state: loadTitan({ titanId }).state,
    })

    const recovery = createDiagnosticRecovery({
      titanId,
      sessions: () => agents.diagnostics().sessions,
      enabled: () => agents.diagnostics().helper.enabled === true,
      changed: kick,
      pause: recoveryPause,
    })

    const withdrawHost = offerHost({
      titanId,
      ask: async ({ body }) => {
        if (body.action === 'cpu-profile') {
          if (typeof body.seconds !== 'number' || typeof body.path !== 'string') {
            throw new TitanError({
              code: 'VALIDATION_ERROR',
              message: 'CPU profile needs seconds and output path',
            })
          }

          return captureCpuProfile({
            seconds: body.seconds,
            path: body.path,
            signal: closing.signal,
          })
        }

        if (body.action === 'refresh-links') {
          if (typeof body.task !== 'string') {
            throw new TitanError({
              code: 'VALIDATION_ERROR',
              message: 'task is required',
            })
          }

          const card = findCard({
            state,
            ref: body.task,
          })
          const followed = followedLinks({ state })
            .some(({ card: linked }) => linked.id === card.id)

          const discovering = discoverableTasks({ state }).some(task => task.id === card.id)

          if (!followed && !discovering) {
            return {
              refreshing: 'none: task has no open pull request links',
              task: card.id,
            }
          }

          tick.refreshLinks({
            task: card.id,
            restart: true,
          })

          return {
            refreshing: 'pull requests',
            task: card.id,
            help: [`Read tasks/${card.id}/task.log for the links once read`],
          }
        }

        if (body.action === 'debug-health') {
          const limit = typeof body.limit === 'number' ? body.limit : DEBUG_LIMIT

          if (!Number.isInteger(limit) || limit < 1 || limit > DEBUG_MAX) {
            throw new TitanError({
              code: 'VALIDATION_ERROR',
              message: 'Invalid health limit',
            })
          }

          return healthFacts({
            blocked: recovery.blocked(),
            state,
            events: recovery.originals(),
            dir,
            now: Date.now(),
            limit,
            runtime: {
              ...agents.diagnostics(),
              scheduler: tick.health(),
            },
          })
        }

        return hostRequest({
          host: agents,
          body,
          usage: {
            spend: tabs.spendNow.spend,
            readings: tabs.readingsNow,
          },
        })
      },
    })

    const sources = createSourceRunner({
      titanId,
      changed: kick,
      state: () => state,
    })

    const request = createServerRoutes({
      titanId,
      dir,
      url,
      token,
      identity,
    })

    const {
      warmCatalog,
      catalogReads,
      catalogCommand,
    } = createCatalog({
      dir,
      state: () => state,
      catalogIndex,
      agents,
    })

    setImmediate(() => {
      if (!closed()) {
        background({
          name: 'catalog warmup',
          context: { titanId },
          run: warmCatalog,
        })
      }
    })

    const {
      runCommand,
      closeClient: closeCommands,
    } = createServerCommands({
      titanId,
      url,
      open,
      state: () => state,
      closed,
      send,
      kick,
      publishDraft: titansChanged,
      agents,
      catalogCommand,
      fileIndex,
      showPage: ({
        ws,
        interest,
      }) => {
        retainThreads({
          ws,
          cards: interest.cards,
        })
        tabs.show({
          ws,
          interest,
        })
      },
      subscriptionMap,
      retainThreads,
      bindThread,
      threadPage,
      threadEntries,
      startWorker,
    })

    const openPageWithInitialInterest = ({
      ws,
      page,
    }: {
      ws: TitanClient
      page?: string[]
    }) => {
      if (!page) {
        return
      }

      try {
        tabs.open({
          ws,
          interest: pageInterest({
            state,
            values: parsePage({ args: page }).values,
          }).interest,
        })
      } catch (error) {
        if (!(error instanceof TitanError)) {
          throw error
        }
      }
    }

    const connect = ({
      ws,
      page,
    }: {
      ws: TitanClient
      page?: string[]
    }): TitanSubscription => {
      clients.add(ws)
      openPageWithInitialInterest({
        ws,
        page,
      })
      send({
        ws,
        message: {
          type: 'hello',
          stateSeq: state.seq,
          build: buildId(),
          titanId: identity,
          installation: titanIdentity({ titanId: '' }),
        },
      })
      sendLatest({ ws })

      return {
        receive({ message }) {
          if (message?.type === 'resync') {
            sendLatest({ ws })
            refreshThread({
              ws,
              resync: true,
            })
          } else if (message?.type === 'command') {
            background({
              name: 'page command',
              context: {titanId},
              run: () => runCommand({
                ws,
                message,
              }),
            })
          } else {
            send({
              ws,
              message: {
                type: 'error',
                id: null,
                error: 'unknown message',
                code: 'VALIDATION_ERROR',
                help: ['Send a command or resync message'],
              },
            })
          }
        },
        close() {
          closeCommands({ ws })
          tabs.closeClient({ ws })
          clients.delete(ws)
          catalogReads.delete(ws)
          clearTimeout(threadTimers.get(ws))
          threadTimers.delete(ws)
          retireThreadClient({ ws })

          for (const map of threadSubscriptions()) {
            const sub = map.get(ws)

            if (sub) {
              sub.watcher?.close()
              clearTimeout(liveThreadTimers.get(sub))
              liveThreadTimers.delete(sub)
            }

            map.delete(ws)
          }
        },
      }
    }

    setup()
    let ingest: Awaited<ReturnType<typeof listenIngest>> | undefined
    const watchers: PathWatch[] = []

    const stop = async ({ deadline }: { deadline?: number } = {}) => {
      closing.abort()
      workerLogs.close()
      gitFollow.close()
      const recovered = await waitForWork({
        titanId,
        work: { 'message recovery': recovery.close() },
        deadline,
      })
      withdrawHost()

      const ran = await waitForWork({
        titanId,
        work: {
          ...tick.running(),
          commands: joinWorkers(),
        },
        deadline,
      })
      const sourced = await waitForWork({
        titanId,
        work: { 'task sources': sources.close() },
        deadline,
      })

      if (recovered.gaveUp || ran.gaveUp || sourced.gaveUp) {
        keepNativeHomeClosed()
      }

      catalogIndex.close()
      fileIndex.close()
      await waitForWork({
        titanId,
        work: { 'agent sessions': agents.close() },
        deadline,
      })
      await spend.close()

      await releaseHold()
      failedRelease = undefined

      const threads = threadSubscriptions().flatMap(map =>
        [...map.values()].flatMap(sub => sub.watcher ?? []))

      for (const w of [
        ...watchers,
        ...folders.values(),
        ...transcripts.values(),
        ...transcriptPolls.values(),
        ...threads,
      ]) {
        w.close()
      }

      folders.clear()
      transcripts.clear()
      transcriptPolls.clear()
      tabs.close()
      threadSubscriptions().forEach(map => map.clear())
      clearTimeout(feed.latestTimer)
      clearTimeout(tick.expiryTimer)
      tick.cancelLoan()

      for (const timer of threadTimers.values()) {
        clearTimeout(timer)
      }

      threadTimers.clear()

      for (const timer of liveThreadTimers.values()) {
        clearTimeout(timer)
      }

      liveThreadTimers.clear()

      for (const ws of clients) {
        closeCommands({ ws })
        ws.terminate()
      }

      clients.clear()
      const listener = ingest

      if (listener) {
        await new Promise(resolve => listener.close(resolve))
        rmSync(
          socketPath({ titanId }),
          { force: true },
        )
      }
    }

    const watched = startupPhase({
      name: 'titan.watch',
      titanId,
    })

    try {
      ingest = await listenIngest({
        titanId,
        onLine: ({ line }) => {
          let entry: unknown

          try {
            entry = JSON.parse(line)
          } catch (error) {
            if (error instanceof SyntaxError) {
              return
            }

            throw error
          }

          if (typeof entry !== 'object' || entry === null || !('id' in entry) || typeof entry.id !== 'string') {
            return
          }

          try {
            spoolWrite({
              titanId,
              entry: {
                ...entry,
                id: entry.id,
              },
            })
            tick.spooled()
          } catch (error) {
            log({
              level: 'error',
              operation: 'ingest.spool',
              titanId,
              error,
            })
          }
        },
      })
      privateDir({ dir: draftsDir({ titanId }) })
      watchers.push(watchPath({
        path: draftsDir({ titanId }),
        changed: titansChanged,
      }))
      watchers.push(watchPath({
        path: dir,
        changed: ({ filename }) => {
          if (!isSavedStateOutput({ filename })) {
            kick()
          }
        },
      }))
      watchers.push(watchPath({
        path: spoolDir({ dir }),
        changed: tick.spooled,
      }))
      workerLogs.reconcile({ state })
    } catch (error) {
      await stop()
      throw error
    } finally {
      watched()
    }

    const recoveryFinished = startupPhase({
      name: 'titan.recover',
      titanId,
    })

    try {
      await agents.recover()
    } catch (error) {
      log({
        level: 'error',
        operation: 'recover',
        titanId,
        error,
      })
    } finally {
      recoveryFinished()
      recovered = true
    }

    kick()
    touchLatest({ ids: Object.keys(state.cards) })

    const reviewedCards = createReviewedCardsKeepingIdentity({ titanId })
    const pageCopy = pageStateCopies({ state: () => reviewedCards({ state }) })

    return {
      url,
      socket: ingest && socketPath({ titanId }),
      view: () => ({
        schedules: schedulePage({
          titanId,
          now: Date.now(),
        }),
        drafts: readDrafts({ titanId }),
        ...dispatchView({ state }),
        state: pageCopy(),
        queue: queue(),
      }),
      request,
      connect,
      settings() {
        for (const ws of clients) {
        // Focus mode and the detail switches decide what a thread page shows.
          for (const map of threadSubscriptions()) {
            if (map.has(ws)) {
              refreshThread({ ws })
            }
          }
        }

        agents.settingsChanged()
        kick()
      },
      async close({
        permanent = false,
        deadline,
      } = {}) {
        if (permanentClose) {
          return permanentClose
        }

        if (permanent) {
          permanentClose = (async () => {
            try {
              await agents.close()
              await agents.stopTools()
            } finally {
              if (!closed()) {
                await stop()
              }
            }
          })()

          try {
            await permanentClose
          } finally {
            permanentClose = undefined
          }

          return
        }

        if (closed()) {
          return
        }

        await stop({ deadline })
      },
    }
  } catch (error) {
    await failedRelease?.()
    throw error
  }
}

export const SERVE_OPTIONS = {
  titan: { type: 'string' },
  port: { type: 'string' },
  'http-socket': { type: 'string' },
} as const
