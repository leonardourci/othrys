import { TitanError } from '#store/errors.ts'
import { homedir } from 'node:os'
import type { TitanState } from '#core/model.ts'
import type { UpgradeOperation } from './model.ts'
import { runUpgrade } from './runner.ts'
import { background } from '#core/background.ts'
import { log } from '#core/diagnostics.ts'
import { readSettings } from '#settings/store.ts'
import { dropRestartNotice, saveRestartNotice } from './restart-notice.ts'
import { dropNotesNotice, saveNotesNotice } from './notes-notice.ts'

const WAIT_MS = 100
// Bound how long messages remain held if the restart process does not complete.
const RESTART_WAIT_MS = 60_000
// A built upgrade restarts at the next moment no agent is mid-turn, but never later than this.
const RESTART_PENDING_MS = 15 * 60_000
// How often a built upgrade looks for a moment no agent is mid-turn.
const IDLE_POLL_MS = 1000

// Upgrades of any Titan this server runs that are installing, building or waiting to restart.
const underway = new Set<string>()

// While one is, the server starts no index process, which would load the new build into the old server's work.
const upgradeUnderway = () => underway.size > 0

// The upgrade this server is pulling, installing, building or checking, for whichever Titan asked for it.
let building: {
  id: string
  stopping: AbortController
} | undefined

const shortHome = ({ path }: { path: string }) => path.startsWith(homedir()) ? `~${path.slice(homedir().length)}` : path

// /upgrade pulls, installs and builds at once; after a passing build it restarts on Restart now,
// at the next moment no agent on any Titan is mid-turn, or after RESTART_PENDING_MS at most.
export function upgradeQueue({
  root,
  state,
  record,
  midTurn,
  workersWithBackground,
  closing,
  restart,
  at,
  pendingMs = RESTART_PENDING_MS,
}: {
  // The Othrys folder; a server without one refuses /upgrade.
  root?: string
  state(): TitanState
  // Appends the operation's new state; eventId marks the Titan message it answers as taken.
  record({
    operation,
    eventId,
  }: {
    operation: UpgradeOperation
    eventId?: string
  }): Promise<void>
  // Whether an agent on any Titan this server runs is mid-turn.
  midTurn(): boolean
  workersWithBackground(): Record<string, string[]>
  closing(): boolean
  restart(): void | Promise<void>
  at(): string
  // How long a built upgrade waits for agents between turns.
  pendingMs?: number
}) {
  const restartNow = new Set<string>()

  const active = () => state().upgrades?.find(operation => [
    'queued',
    'running',
    'waiting',
    'restarting',
  ].includes(operation.state))

  const monitorRestart = async ({
    id,
    upgrade = false,
  }: {
    id: string
    upgrade?: boolean
  }) => {
    const deadline = Date.now() + RESTART_WAIT_MS
    let failure: string | undefined

    try {
      if (upgrade) {
        saveRestartNotice({
          notice: {
            at: at(),
            tasksByTitan: workersWithBackground(),
          },
        })
        const version = state().upgrades?.find(operation => operation.id === id)?.version

        if (version) {
          saveNotesNotice({ version })
        }
      }

      const result = restart()

      if (result) {
        await Promise.race([
          result,
          new Promise<void>(resolve => setTimeout(
            resolve,
            RESTART_WAIT_MS,
          ).unref()),
        ])
      }
    } catch (error) {
      failure = (error as Error).message
    }

    while (!failure && !closing() && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(
        resolve,
        WAIT_MS,
      ))
    }

    if (closing()) {
      return
    }

    const operation = state().upgrades?.find(item => item.id === id && item.state === 'restarting')

    if (operation) {
      if (upgrade) {
        try {
          dropRestartNotice()
          dropNotesNotice()
        } catch (error) {
          log({
            level: 'error',
            operation: 'remove failed upgrade restart notice',
            error,
          })
        }
      }

      await record({
        operation: {
          ...operation,
          state: 'failed',
          failed: 'restart',
          error: failure ?? 'The application did not restart.',
          endedAt: at(),
          steps: operation.steps.map(step => step.step === 'restart' ? {
            ...step,
            state: 'failed',
          } : step),
        },
      })
    }
  }

  const run = async ({ queued }: { queued: UpgradeOperation }) => {
    // A queued upgrade cut by a stop runs when the next server starts.
    if (closing()) {
      return
    }

    const running: UpgradeOperation = {
      ...queued,
      state: 'running',
      startedAt: at(),
    }
    await record({ operation: running })
    underway.add(running.id)
    const mine = {
      id: running.id,
      stopping: new AbortController(),
    }

    // An upgrade asked for while another Titan's runs is refused at once and leaves that one's stop alone.
    if (!building) {
      building = mine
    }

    let result: Awaited<ReturnType<typeof runUpgrade>>

    try {
      const { settings } = readSettings()
      result = await runUpgrade({
        root: root!,
        channel: settings.upgradeChannel,
        refreshDesktop: settings.desktopRefreshOnUpgrade,
        refreshAndroid: settings.androidRefreshOnUpgrade,
        signal: mine.stopping.signal,
        progress: async ({ steps }) => await record({
          operation: {
            ...running,
            steps: structuredClone(steps),
          },
        }),
      })
    } finally {
      if (building === mine) {
        building = undefined
      }
    }

    const {
      state: outcome,
      ...rest
    } = result

    if (outcome !== 'upgraded') {
      underway.delete(running.id)
      await record({
        operation: {
          ...running,
          ...rest,
          state: outcome,
          endedAt: at(),
        },
      })

      return
    }

    const waiting: UpgradeOperation = {
      ...running,
      ...rest,
      state: 'waiting',
      restartBy: new Date(Date.now() + pendingMs).toISOString(),
    }
    await record({ operation: waiting })
    await restartWhenIdle({ waiting })
  }

  const restartWhenIdle = async ({ waiting }: { waiting: UpgradeOperation }) => {
    const deadline = Date.parse(waiting.restartBy!)

    while (!closing() && !restartNow.has(waiting.id) && Date.now() < deadline && midTurn()) {
      await new Promise(resolve => setTimeout(
        resolve,
        IDLE_POLL_MS,
      ))
    }

    underway.delete(waiting.id)

    // The server is stopping anyway; the next one starts on the built code and records the upgrade done.
    if (closing()) {
      restartNow.delete(waiting.id)

      if (waiting.version) {
        saveNotesNotice({ version: waiting.version })
      }

      return
    }

    try {
      await record({
        operation: {
          ...waiting,
          state: 'restarting',
          steps: [
            ...waiting.steps,
            {
              step: 'restart',
              state: 'running',
              seconds: 0,
            },
          ],
        },
      })
    } finally {
      restartNow.delete(waiting.id)
    }

    await monitorRestart({
      id: waiting.id,
      upgrade: true,
    })
  }

  const enqueue = ({ queued }: { queued: UpgradeOperation }) => background({
    name: 'upgrade',
    run: async () => {
      try {
        await run({ queued })
      } catch (error) {
        underway.delete(queued.id)
        await record({
          operation: {
            ...queued,
            state: 'failed',
            error: (error as Error).message,
            rolledBack: false,
            endedAt: at(),
          },
        })
      }
    },
  })

  const refuse = async ({
    id,
    folder,
    reason,
  }: {
    id: string
    folder: string
    reason: string
  }) => {
    const refused: UpgradeOperation = {
      id,
      state: 'refused',
      folder,
      queuedAt: at(),
      endedAt: at(),
      steps: [],
      reasons: [reason],
    }
    await record({
      operation: refused,
      eventId: `${id}:hosted`,
    })

    return refused
  }

  return {
    async restart({ id }: { id: string }) {
      if (state().upgrades?.some(operation => operation.id === id)) {
        return
      }

      if (active()) {
        throw new TitanError({
          code: 'UPGRADE_BUSY',
          message: 'Wait for the current upgrade or restart to finish',
        })
      }

      await record({
        operation: {
          id,
          state: 'restarting',
          folder: root ? shortHome({ path: root }) : '',
          queuedAt: at(),
          startedAt: at(),
          steps: [
            {
              step: 'restart',
              state: 'running',
              seconds: 0,
            },
          ],
        },
        eventId: `${id}:hosted`,
      })
      background({
        name: 'restart',
        run: () => monitorRestart({ id }),
      })
    },

    async request({ id }: { id: string }): Promise<UpgradeOperation> {
      // One upgrade at a time: a second request while one waits or runs changes nothing.
      const existing = state().upgrades?.find(operation => operation.id === id) ?? active()

      if (existing) {
        return existing
      }

      if (!root) {
        return await refuse({
          id,
          folder: '',
          reason: 'This Othrys server has no folder to upgrade.',
        })
      }

      // Another Titan's upgrade still builds or waits to restart; a second build in the same folder would be cut by that restart.
      if (upgradeUnderway()) {
        return await refuse({
          id,
          folder: shortHome({ path: root }),
          reason: 'Another upgrade is already running.',
        })
      }

      const queued: UpgradeOperation = {
        id,
        state: 'queued',
        folder: shortHome({ path: root }),
        queuedAt: at(),
        steps: [],
      }
      await record({
        operation: queued,
        eventId: `${id}:hosted`,
      })
      enqueue({ queued })

      return queued
    },

    sendNow({ id }: { id: string }) {
      const operation = state().upgrades?.find(operation => operation.id === id)

      if (!operation) {
        throw new TitanError({
          message: `Upgrade not found: ${id}`,
          code: 'NOT_FOUND',
        })
      }

      if (operation.state === 'restarting' || operation.state === 'done') {
        return operation
      }

      if (operation.state !== 'waiting') {
        throw new TitanError({
          message: `Upgrade is not waiting to restart: ${id}`,
          code: 'CONFLICT',
        })
      }

      restartNow.add(id)

      return operation
    },

    // Stops the running upgrade, which goes back as a failed step does; a restart already under way cannot be stopped.
    stop() {
      const operation = active()

      if (operation?.state === 'restarting') {
        return 'restarting'
      }

      if (operation?.state !== 'running' || building?.id !== operation.id) {
        return undefined
      }

      building.stopping.abort()

      return 'stopping'
    },

    // After a restart: the upgrade that restarted this server is done, a queued one queues again,
    // and one a stop cut mid-run failed and may have left the folder partly upgraded.
    async recover() {
      for (const operation of state().upgrades ?? []) {
        // A built upgrade that waited to restart runs its new code now, whatever restarted this server.
        if (operation.state === 'restarting' || operation.state === 'waiting') {
          await record({
            operation: {
              ...operation,
              state: 'done',
              endedAt: at(),
              steps: operation.steps.map(step => step.step === 'restart' ? {
                ...step,
                state: 'done',
              } : step),
            },
          })
        } else if (operation.state === 'queued') {
          enqueue({ queued: operation })
        } else if (operation.state === 'running') {
          await record({
            operation: {
              ...operation,
              state: 'failed',
              failed: operation.steps.at(-1)?.step,
              error: 'Othrys stopped during the upgrade.',
              rolledBack: false,
              endedAt: at(),
            },
          })
        }
      }
    },
  }
}
