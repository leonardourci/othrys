import { watchTaskRuns } from '#tasks/state-lines.ts'
import { schedulesChanged, watchSchedules } from '#schedules/changes.ts'
import { createClockJumpCheck } from './clock-jump.ts'
import { notificationPage, onNotificationPageChange } from '#notifications/notifications.service.ts'
import { TITAN_ID } from '#titan/identity.ts'
import { listenWhileStarting } from '#connection/startup/http.ts'
import { modelNames } from '#accounts/model-catalog.ts'
import { pageDocument } from '#accounts/page-dispatch.ts'
import { forgetReadings, onAccountsChanged, pageAccounts } from '#accounts/usage.service.ts'
import { checkAccountsAtWork, tellAccountsRunningOut } from '#accounts/running-out.ts'
import { readFirstSignIns } from '#accounts/first-agents.ts'
import { connectRunner } from '#runner/connection.ts'
import { createComputerService } from '#computer/computer.service.ts'
import { keepDriverCurrent } from '#computer/control.ts'
import { computerRoute } from '#computer/relay.ts'
import { tellOwner } from '#computer/tell-owner.ts'
import { COMPUTER_PATH, computerUses, ownAddresses, runningComputer } from '#computer/running.ts'
import { runningVoice } from '#voice/cli.ts'
import { checkHeat, hotMachines, onHeatChange, readChartsAhead, tellRunsOfBefore, updateProgram } from '#machines/machines.service.ts'
import { isInstallPath, serveInstall } from '#machines/serve-install.ts'
import { createVoiceService } from '#voice/service.ts'
import { voiceRoute } from '#voice/routes.ts'
import { activatePendingBuild, reclaimInactiveBuilds } from '#upgrade/pending.ts'
import { startStartup, startupPhase } from '#diagnostics/startup.ts'
import { ensureHomeFormat } from '#store/home-format.ts'
import { ensureDocumentsFolder } from '#documents/folder.ts'
import { clearOldPages } from '#documents/kept-pages.ts'
import { othrysHome } from '#store/paths.ts'
import { upgradeOldFormat } from '#store/format-backup.ts'
import { beginBackupRetention, recordFailedBackupStart } from '#store/backup-retention.ts'
import { titanNotice } from '#titan/settings-notice.ts'
import { serveAndroidUpdate } from '#upgrade/android.ts'
import { fillRanDays } from '#tasks/times.ts'
import { jsonCopyReusing } from '#store/json-copy.ts'
import { ownsDesktopProcess } from '#setup/desktop.ts'
import { requestRestart } from '#upgrade/restart.ts'
import { installedVersion, readBuildVersion, runningVersion } from '#cli/version.ts'
import { recordStart } from '#changelog/last-start.ts'
import { listenForRunners, type RunnerHub } from '#runner/hub.ts'
import { keepNativeHomeClosed, nativeHome, openNativeHome, openedNativeHome } from '#store/native-home.ts'
import { trackChildren } from '#agents/children.ts'
import { finishTitanRemoval } from '#titan/remove.ts'
import { recoverOwnerCommands } from '#cli/confirmations.ts'
import { withLogRequest } from '#diagnostics/context.ts'
import { type IncomingMessage, type ServerResponse } from 'node:http'
import { randomUUID, timingSafeEqual } from 'node:crypto'
import { basename, dirname, join } from 'node:path'
import { mkdirSync, readFileSync, rmSync } from 'node:fs'
import { WebSocketServer } from 'ws'
import { constants } from 'node:zlib'
import { createSocketOutbox, MAX_SOCKET_BYTES } from '#connection/socket-outbox.ts'
import { createSocketHistory, type SocketCursor, type SocketFrame } from '#connection/socket-history.ts'
import { pageChanges, type HomeMessage, type HomePage, type PageChanges, type TitanPage } from '#connection/socket-state.ts'
import { agentsMidTurn, holdRestarts, reserveIdleRestart } from '#workers/hosting/host.ts'
import { SETTINGS_ROUTE, allowedRequest, pageRoute, requestUrl, TITAN_PATH, WEB_ROOT, type RunningServer, type MountedTitan, type TitanSubscription, type ServerMessage, type TitanClient } from '#connection/server-transport.ts'
import { MAX_SAVE_BYTES, messageLimit } from '#connection/server-protocol.ts'
import type { UpgradeStatus } from '#upgrade/model.ts'
import { background } from './background.ts'
import { addShellPath, missesAgentOfThisHome } from './shell-path.ts'
import { createMovedTitans, createTitan, listTitans, settleNewTitans } from '#connection/server-titans.ts'
import { BACKGROUND_STOP_MS, waitForWork } from '#workers/stop-wait.ts'
import { bearer, reply, serveStatic, buildId, parseMessage } from '#connection/server-http.ts'
import { titanIds, titansDir } from '#store/home-migration.ts'
import { titanRemoval, upgradeCheck, localToken, titanIdentity, claimServer, infoPath, type ServerInfo } from './server-state.ts'
import { serviceFile } from '#setup/service.ts'
import { refreshSkillLinks } from '#setup/skills.ts'
import { refreshInstalledHooks } from '#setup/hooks.ts'
import { runForRequest } from '#cli/api-run.ts'
import { readBody } from '#connection/server-http.ts'
import { TitanError } from '#store/errors.ts'
import { CREATION_POLL_MS, RETRY_MS, UPGRADE_CHECK_MS, UPGRADE_RECHECK_MS, mountOwnedTitan, type TitanMountOptions } from './server.ts'
import { pollPath, watchPath } from '#store/watch.ts'
import { pageSettings, readSettings } from '#settings/store.ts'
import { keepAgentsAtWork } from '#titan/agent-loan.ts'
import { HAND_EDIT, onSettingsChange, readSettingsFile, resetSettingsReadCache, settingsPath, unreadSettings } from '#settings/file.ts'
import { DEFAULT_SETTINGS } from '#settings/settings.ts'
import { recordProjectChanges } from '#projects/settings.ts'
import { finishSettingsMove, markInstalledChangesSeen, migrateDevelopmentUpgradeChannel, migrateDispatchLevels, migrateFocusModeDefault, moveSettingsFile } from '#settings/migrate.ts'
import { replaceFile } from '#store/storage.ts'
import { upgradeAvailable } from '#upgrade/runner.ts'
import { comingChanges } from '#upgrade/coming.ts'
import type { Changelog } from '#changelog/notes.ts'
import { logPageLines } from '#diagnostics/page-lines.ts'
import { startServerLogs } from '#diagnostics/server-logs.ts'
import { createHypnos } from '#hypnos/hypnos.service.ts'
import type { KeepAwakeHost } from '#hypnos/keep-awake.ts'
import { flushLogs, log } from '#diagnostics/diagnostics.ts'
import { titanExists, loadTitan } from '#store/store.ts'
import { setProbeTimeout } from '#setup/check.ts'
import { setMergeChecksTiming } from '#tasks/delivery/merge.ts'
import { splitArchive } from '#memory/archive.ts'
import { onMemoryChange, watchMemory } from '#memory/watch.ts'

const COMMAND_RESTORE_TIMEOUT_MS = 60_000
const SOCKET_DEFLATE_MIN_BYTES = 1024
const MESSAGE_TOO_BIG = 1009
const COMPUTER_NEWS_MS = 100
const HEAT_CHECK_MS = 30_000
const CLOCK_CHECK_MS = 60_000
const ACCOUNT_CHECK_MS = 60_000
const CALM_AFTER_START_MS = 60_000
const SHOW_WAIT_AFTER_MS = 1000

// A page's open cards as page command arguments, from its subscribe message or its socket URL.
const pageArgs = ({ value }: { value: unknown }) => Array.isArray(value) && value.every(arg => typeof arg === 'string')
  ? value
  : undefined

const parseJson = ({ text }: { text: string | null }): unknown => {
  if (text === null) {
    return undefined
  }

  try {
    return JSON.parse(text)
  } catch {
    // An unreadable value is the same as none: the page sends its cards again as a page command.
    return undefined
  }
}

function builtChangelog({ folder }: { folder: string }) {
  try {
    return JSON.parse(readFileSync(
      join(
        folder,
        'changelog.json',
      ),
      'utf8',
    )) as Changelog
  } catch {
    return undefined
  }
}

async function sayNoBackup({ error }: { error: Error }): Promise<void> {
  log({
    level: 'warn',
    operation: 'home.backup',
    error,
  })

  for (const titanId of titanIds()) {
    try {
      await titanNotice({
        titanId,
        id: 'home-backup-failed',
        at: new Date().toISOString(),
        text: `Othrys could not save a copy of its data before this version changed the home to format 2: ${error.message}\n\nThe start went on and nothing was deleted, but there is no complete way back to the version before. If you may want one, restore a backup of your own.`,
        multiline: true,
      })
    } catch (noticeError) {
      log({
        level: 'warn',
        operation: 'home.backup-notice',
        titanId,
        error: noticeError,
      })
    }
  }
}

export function watchFactChanges({
  changed,
  titansChanged,
  closing,
}: {
  changed({
    titanId,
    at,
  }: {
    titanId?: string
    at?: string
  }): void
  titansChanged(): void
  closing: AbortSignal
}) {
  const home = nativeHome()
  watchTaskRuns({
    home,
    changed,
    closing,
  })
  watchSchedules({
    changed: () => {
      if (othrysHome() !== home.path) {
        return
      }

      titansChanged()
      changed({})
    },
    closing,
  })
}

export async function startServer({
  titanId = 'default',
  port = 0,
  httpSocket,
  taskFilesRecheckMs,
  ...options
}: {
  titanId?: string
  port?: number
  httpSocket?: string
  commandRestoreTimeoutMs?: number
  // How often the process line is written; tests shorten it.
  processLineMs?: number
  heatCheckMs?: number
  clockCheckMs?: number
  accountCheckMs?: number
  calmAfterStartMs?: number
  upgradeCheckNow?(): number
  diskCleanupMs?: number
  backupRetentionNow?(): number
  mergeChecks?: {
    delay: number
    limit: number
  }
  probeTimeout?: number
  taskFilesRecheckMs?: number
  build?: string
  runnerVersion?: string
  hypnosKeepAwake?: KeepAwakeHost
  agentsInRunner?: boolean
} & TitanMountOptions): Promise<RunningServer> {
  const starting = performance.now()

  if (options.mergeChecks) {
    setMergeChecksTiming(options.mergeChecks)
  }

  if (options.probeTimeout !== undefined) {
    setProbeTimeout({ timeout: options.probeTimeout })
  }

  try {
    ensureHomeFormat()
  } catch (error) {
    recordFailedBackupStart({ home: othrysHome() })

    throw error
  }

  const releaseClaim = await claimServer()
  await forgetReadings()
  const startup = startStartup()
  const isService = process.env.OTHRYS_SERVICE_ROLE === 'application'
    || process.env.XPC_SERVICE_NAME === serviceFile().label
  const shellPathAdded = isService ? addShellPath() : undefined
  const settingsLoaded = startup.phase({ name: 'settings.load' })
  let early: Awaited<ReturnType<typeof listenWhileStarting>> | undefined
  let epoch: string
  let logs: ReturnType<typeof startServerLogs> | undefined
  let backupRetention: ReturnType<typeof beginBackupRetention> | undefined

  const backupRetentionAction = ({ action }: { action: 'ready' | 'failed' | 'stop' }) => {
    try {
      backupRetention?.[action]()
    } catch (error) {
      backupRetention = undefined
      log({
        operation: 'home.backup.retention',
        level: 'warn',
        error,
      })
    }
  }

  try {
    try {
      backupRetention = beginBackupRetention({
        home: othrysHome(),
        now: options.backupRetentionNow,
      })
    } catch (error) {
      log({
        operation: 'home.backup.retention',
        level: 'warn',
        error,
      })
    }

    const {
      backupError,
      skipped: notCopied,
    } = upgradeOldFormat({ home: othrysHome() })
    ensureHomeFormat({ initialize: true })
    ensureDocumentsFolder()

    try {
      refreshSkillLinks()
    } catch (error) {
      log({
        level: 'warn',
        operation: 'skills.refresh',
        error: String(error),
      })
    }

    resetSettingsReadCache()
    const renamed = migrateDevelopmentUpgradeChannel()
    const moved = await moveSettingsFile()
    const archiveSplit = splitArchive()
    const focusMigration = migrateFocusModeDefault()
    const levelsMigration = migrateDispatchLevels()
    const changelog = builtChangelog({ folder: options.build ?? WEB_ROOT })
    const seenMigration = markInstalledChangesSeen({ installed: changelog })
    const { settings } = readSettings()
    settingsLoaded()

    try {
      if (!unreadSettings()) {
        refreshInstalledHooks()
      }
    } catch (error) {
      log({
        level: 'warn',
        operation: 'hooks.refresh',
        error: String(error),
      })
    }

    logs = startServerLogs({
      settings,
      processLineMs: options.processLineMs,
    })
    startup.publish()
    const listening = startup.phase({ name: 'http.listen' })

    try {
      early = await listenWhileStarting({
        port,
        socket: httpSocket,
        titanId,
        pageServed: () => startup.milestone({ name: 'page.first' }),
      })
    } finally {
      listening()
    }

    const homeLoaded = startup.phase({ name: 'home.load' })

    try {
      epoch = await startup.during({
        run: async () => (await openNativeHome({ taskFilesRecheckMs })).epoch,
      })
    } finally {
      homeLoaded()
    }

    try {
      recordStart({
        changelog,
        label: options.build
          ? readBuildVersion({ out: options.build })?.label
          : runningVersion.label,
        titans: titanIds(),
        at: new Date().toISOString(),
      })
    } catch (error) {
      log({
        level: 'error',
        operation: 'changelog.last-start',
        error,
      })
    }

    const finished = await finishSettingsMove()
    await createMovedTitans()

    for (const name of notCopied) {
      log({
        level: 'warn',
        operation: 'home.backup-skipped',
        name,
      })
    }

    if (backupError) {
      await sayNoBackup({ error: backupError })
    }

    for (const name of [
      renamed,
      moved,
      archiveSplit,
      focusMigration,
      levelsMigration,
      seenMigration,
      finished,
    ]) {
      if (name) {
        log({
          operation: 'settings.migrated',
          name,
        })
      }
    }
  } catch (error) {
    backupRetentionAction({ action: 'failed' })
    startup.finish({
      status: 'failed',
      error,
    })

    try {
      await early?.close()
    } catch (closeError) {
      log({
        level: 'error',
        operation: 'startup.close',
        error: closeError,
      })
    } finally {
      logs?.close()
      releaseClaim()
    }

    throw error
  }

  const serverLogs = logs
  const http = early.http

  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: MAX_SAVE_BYTES,
    perMessageDeflate: {
      serverNoContextTakeover: true,
      threshold: SOCKET_DEFLATE_MIN_BYTES,
      zlibDeflateOptions: { level: constants.Z_BEST_SPEED },
    },
  })
  let importing = true
  const startingTitans = new Set([
    ...titanIds(),
    titanId,
    'default',
  ])
  const mounts = new Map<string, Promise<MountedTitan>>()
  const served = new Map<string, MountedTitan>()
  const unmountedStops = new Set<Promise<void>>()
  const pendingLogs = new Map<string, () => void>()
  const skipped: Record<string, string> = {}
  let closed = false
  let summariesQueued = false
  const homeDelta = ({ frame }: { frame: SocketFrame<PageChanges> }): HomeMessage => ({
    type: 'home.delta',
    cursor: {
      epoch: frame.epoch,
      seq: frame.seq,
    },
    changes: frame.value,
  })
  const homeHistory = createSocketHistory<PageChanges>({
    epoch,
    measure: ({ frame }) => Buffer.byteLength(JSON.stringify(homeDelta({ frame }))),
  })
  const homeClients = new Set<({ message }: { message: HomeMessage }) => void>()

  const homeSettings = (): HomePage['settings'] => {
    return {
      settings: pageSettings(),
      revision: readSettings().revision,
    }
  }

  const memory = watchMemory({ interval: CREATION_POLL_MS })
  const hypnos = await createHypnos({
    keepAwake: options.hypnosKeepAwake,
  })
  let home: HomePage = {
    hypnos: hypnos.pages(),
    titans: [],
    settings: homeSettings(),
    upgrade: null,
    memory: [],
    accounts: pageAccounts(),
    dispatch: pageDocument(),
    modelNames: modelNames(),
    hotMachines: hotMachines(),
    computer: {},
    notifications: notificationPage(),
    scopes: {},
  }

  let upgradeStatus: UpgradeStatus | null = null

  let computerNews: NodeJS.Timeout | undefined

  const publishHome = () => {
    const next = {
      ...jsonCopyReusing({
        previous: home,
        value: {
          titans: listTitans(),
          settings: homeSettings(),
          upgrade: upgradeStatus,
          memory: memory.files(),
          accounts: pageAccounts(),
          dispatch: pageDocument(),
          modelNames: modelNames(),
          hotMachines: hotMachines(),
          computer: computerUses(),
          hypnos: hypnos.pages(),
          notifications: notificationPage(),
        },
      }) as Omit<HomePage, 'scopes'>,
      scopes: Object.fromEntries([...served].map(([
        id,
        mount,
      ]) => {
        const {
          state,
          ...page
        } = mount.view()

        return [
          id,
          {
            ...jsonCopyReusing({
              previous: home.scopes[id],
              value: page,
            }) as Omit<TitanPage, 'state'>,
            state,
          },
        ]
      })),
    }
    const changes = pageChanges({
      before: home,
      after: next,
    })

    if (changes) {
      const frame = homeHistory.append({ value: changes })
      home = next
      const message = homeDelta({ frame })

      for (const send of homeClients) {
        send({ message })
      }
    }
  }

  const titansChanged = () => {
    if (closed || summariesQueued) {
      return
    }

    summariesQueued = true
    background({
      name: 'Titan summaries',
      run: () => {
        summariesQueued = false

        if (closed) {
          return
        }

        publishHome()
      },
    })
  }

  const stopHypnos = hypnos.subscribe({ changed: titansChanged })

  const runner = connectRunner({
    version: options.runnerVersion,
    socketDirectory: httpSocket ? dirname(httpSocket) : undefined,
  })
  let runnerChoice = options.agentsInRunner

  const usesRunnerOnceSettingsAreRead = () => {
    if (runnerChoice === undefined && !unreadSettings()) {
      runnerChoice = readSettings().settings.agentsInRunner
    }

    return runnerChoice ?? DEFAULT_SETTINGS.agentsInRunner
  }

  if (usesRunnerOnceSettingsAreRead()) {
    await runner.findRunning()
  } else {
    await runner.close()
  }

  const voice = createVoiceService()
  runningVoice.service = voice
  const computer = createComputerService({
    titans: () => [...served.keys()],
    changed: () => {
      computerNews ??= setTimeout(
        () => {
          computerNews = undefined

          if (!closed) {
            publishHome()
          }
        },
        COMPUTER_NEWS_MS,
      ).unref()
    },
  })
  runningComputer.service = computer
  const releaseRestarts = holdRestarts({ busy: voice.dictations.active })
  let runnerHub: RunnerHub | undefined
  // Clients that send no Origin are local programs, not pages; writes still need the token.
  const hosts = new Set<string>()
  const origins = new Set<string>()
  let allowedHosts = readSettings().settings.allowedHosts

  const allowed = ({ req }: { req: IncomingMessage }) => {
    const isAllowed = allowedRequest({
      host: req.headers.host,
      origin: req.headers.origin,
      hosts,
      origins,
      allowedHosts,
    })

    if (isAllowed && req.headers.host) {
      ownAddresses.add(req.headers.host.toLowerCase())
    }

    return isAllowed
  }

  const request = async ({
    req,
    res,
  }: {
    req: IncomingMessage
    res: ServerResponse
  }): Promise<void> => {
    if (!allowed({ req })) {
      return reply({
        res,
        status: 403,
        body: {
          error: 'origin or host not allowed',
          code: 'FORBIDDEN',
        },
      })
    }

    const {
      pathname: path,
      search,
    } = requestUrl({ url: req.url })

    if (path === '/api/startup') {
      if (!bearer({ req })) {
        return reply({
          res,
          status: 401,
          body: {
            error: 'missing or wrong token',
            code: 'UNAUTHORIZED',
          },
        })
      }

      return reply({
        res,
        status: 200,
        body: { starting: false },
      })
    }

    const [
      , id,
      rest,
    ] = TITAN_PATH.exec(path) ?? []

    const isPage = id !== undefined && (rest === '/' || pageRoute({ path: rest }))
      && req.method === 'GET'

    if (isPage) {
      res.once(
        'finish',
        () => {
          // Headers passed directly to writeHead are not available through getHeader.
          if (res.statusCode === 200) {
            startup.milestone({ name: 'page.first' })
          }
        },
      )
    }

    if (id !== undefined) {
      const mount = served.get(id)

      if (!mount) {
        if ((req.method === 'GET' || req.method === 'HEAD') && (rest === '/' || pageRoute({ path: rest }))
          && titanIds().includes(id)) {
          return serveStatic({
            req,
            res,
            path: '/',
            home: `/titan/${id}/`,
            page: {
              token: localToken(),
              identity: titanIdentity({ titanId: id }),
              base: `/titan/${id}/`,
            },
          })
        }

        return reply({
          res,
          status: 404,
          body: {
            error: `Titan not served: ${id}`,
            code: 'NOT_FOUND',
            ...(skipped[id] ? { reason: skipped[id] } : {}),
          },
        })
      }

      if (rest === undefined) {
        return void res.writeHead(
          308,
          { location: `/titan/${id}/` },
        ).end()
      }

      return mount.request({
        req,
        res,
        path: rest,
        search,
      })
    }

    if (path.startsWith('/api/voice/')) {
      if (!bearer({ req })) {
        return reply({
          res,
          status: 401,
          body: {
            error: 'missing or wrong token',
            code: 'UNAUTHORIZED',
          },
        })
      }

      return voiceRoute({
        req,
        res,
        path,
        service: voice,
      })
    }

    if (COMPUTER_PATH.test(path)) {
      return computerRoute({
        req,
        res,
        path,
        service: computer,
      })
    }

    if (req.method === 'POST' && path === '/api/desktop-update') {
      if (!bearer({ req })) {
        return reply({
          res,
          status: 401,
          body: { error: 'missing or wrong token' },
        })
      }

      const body = await readBody({ req }) as { version?: string }

      if (!readSettings().settings.desktopUpdates || !ownsDesktopProcess()) {
        return reply({
          res,
          status: 200,
          body: { update: 'unchanged' },
        })
      }

      if (typeof body?.version !== 'string') {
        return reply({
          res,
          status: 400,
          body: { error: 'A target version is required' },
        })
      }

      if (body.version === installedVersion()) {
        return reply({
          res,
          status: 200,
          body: { update: 'current' },
        })
      }

      const release = reserveIdleRestart()

      if (!release) {
        return reply({
          res,
          status: 200,
          body: { update: 'waiting' },
        })
      }

      reply({
        res,
        status: 200,
        body: { update: 'restarting' },
      })
      background({
        name: 'desktop service update',
        run: async () => {
          try {
            await (options.restart ?? requestRestart)()
          } finally {
            release()
          }
        },
      })

      return
    }

    if (req.method === 'POST' && path === '/api/run') {
      if (!bearer({ req })) {
        return reply({
          res,
          status: 401,
          body: {
            error: 'missing or wrong token',
            code: 'UNAUTHORIZED',
          },
        })
      }

      return reply({
        res,
        status: 200,
        body: await runForRequest({
          body: await readBody({ req }),
          waitForTitanRestore,
        }),
      })
    }

    if (req.method !== 'GET' && req.method !== 'HEAD') {
      return reply({
        res,
        status: 405,
        body: {
          error: 'method not allowed',
          code: 'METHOD_NOT_ALLOWED',
        },
      })
    }

    if (isInstallPath({ path })) {
      return serveInstall({
        path,
        req,
        res,
      })
    }

    if (path === '/android-update' || path.startsWith('/android-update/')) {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.writeHead(
          405,
          { allow: 'GET, HEAD' },
        ).end()

        return
      }

      return serveAndroidUpdate({
        path,
        res,
        head: req.method === 'HEAD',
      }).catch(error => {
        if (res.destroyed) {
          return
        }

        log({
          level: 'error',
          operation: 'serve Android update',
          error,
        })

        if (res.headersSent) {
          res.destroy()
        } else {
          res.writeHead(
            500,
            { 'cache-control': 'no-store' },
          ).end()
        }
      })
    }

    if (path === '/health') {
      const titans = [...served.keys()].sort()
      const body = {
        pid: process.pid,
        build: buildId(),
        version: installedVersion(),
        titans,
        skipped,
        midTurn: agentsMidTurn(),
        runners: usesRunnerOnceSettingsAreRead() ? runner.status() : undefined,
      }

      return reply({
        res,
        status: 200,
        body,
      })
    }

    const home = `/titan/${titanId}/${search}`

    if (path === '/') {
      return void res.writeHead(
        302,
        { location: home },
      ).end()
    }

    if (SETTINGS_ROUTE.test(path)) {
      return serveStatic({
        req,
        res,
        path: '/',
        home,
        page: {
          token: localToken(),
          identity: titanIdentity({ titanId }),
          base: `/titan/${titanId}/`,
        },
      })
    }

    serveStatic({
      req,
      res,
      path,
      home,
    })
  }

  if (shellPathAdded && missesAgentOfThisHome()) {
    const { waitsFor } = early
    const slow = setTimeout(
      () => waitsFor({ what: 'your shell to say where your agents are' }),
      SHOW_WAIT_AFTER_MS,
    )
    // KEEP: before the first Titan opens, so that no agent starts with a PATH that misses it.
    await shellPathAdded
    clearTimeout(slow)
  }

  early.activate({
    // eslint-disable-next-line othrys/object-params -- Node owns the request listener signature.
    request: async (
      req,
      res,
    ) => {
      const started = performance.now()
      const requestId = randomUUID()
      const routeFamily = /^\/(api|health)(?:[/?]|$)/.exec(req.url ?? '')?.[1] ?? 'static'
      res.once(
        'close',
        () => log({
          operation: 'http.request',
          requestId,
          name: routeFamily,
          status: res.writableFinished ? String(res.statusCode) : 'aborted',
          ms: performance.now() - started,
          detailed: res.writableFinished && res.statusCode < 400,
        }),
      )

      try {
        await withLogRequest({
          requestId,
          response: res,
          run: () => request({
            req,
            res,
          }),
        })
      } catch (error) {
        log({
          level: 'error',
          operation: 'http.request',
          requestId,
          name: routeFamily,
          error,
        })

        if (res.destroyed || res.writableEnded) {
          return
        }

        if (res.headersSent) {
          res.destroy()

          return
        }

        try {
          reply({
            res,
            status: 500,
            body: {
              error: 'request failed',
              code: 'INTERNAL_ERROR',
            },
          })
        } catch {
          res.destroy()
        }
      }
    },
  })

  http.on(
    'upgrade',
    (
      req,
      socket,
      head,
    ) => {
      // The HTTP server unhooks its own error listener on upgrade, so a client gone mid-upgrade would crash the server.
      socket.on(
        'error',
        () => socket.destroy(),
      )
      const url = requestUrl({ url: req.url })

      // ponytail: /ws, like /, is the named Titan's, for tabs from before one server and the Vite dev page.
      const requested = url.searchParams.get('scope')
      const initialScope = requested && served.has(requested) ? requested : titanId
      const [
        , id,
        rest,
      ] = url.pathname === '/ws' ? [
        '',
        initialScope,
        '/ws',
      ] : TITAN_PATH.exec(url.pathname) ?? []
      const mount = id === undefined ? undefined : served.get(id)

      if (!mount || rest !== '/ws' || !allowed({ req })) {
        socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n')

        return
      }

      const token = Buffer.from(localToken())
      const given = Buffer.from(url.searchParams.get('token') ?? '')

      if (given.length !== token.length || !timingSafeEqual(
        given,
        token,
      )) {
        socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n')

        return
      }

      wss.handleUpgrade(
        req,
        socket,
        head,
        ws => {
          const subscriptions = new Map<string, TitanSubscription>()
          const attaching = new Map<string, symbol>()
          const scoped = url.searchParams.get('scoped') === '1'
          const readsHome = url.searchParams.get('home') === '1'
          const primary = id!

          const outbox = createSocketOutbox({
            socket: {
              get bufferedAmount() {
                return ws.bufferedAmount
              },
              open: () => ws.readyState === ws.OPEN,
              send({
                text,
                message,
              }) {
                ws.send(text)
                log({
                  operation: 'socket.send',
                  detailed: true,
                  titanId: message.scope ?? primary,
                  name: message.type,
                  bytes: Buffer.byteLength(text),
                  backlog: ws.bufferedAmount,
                })
              },
              disconnect: () => ws.terminate(),
            },
          })

          const send = ({
            message,
            snapshot,
          }: {
            message: ServerMessage
            snapshot?: boolean
          }) => {
            if (message.type === 'latest') {
              startup.milestone({ name: 'live.first' })
            }

            return outbox.send({
              message,
              snapshot,
            })
          }

          const sendHome = ({ message }: { message: HomeMessage }) => {
            send({ message })
          }

          if (readsHome) {
            publishHome()
            const cursor = parseJson({ text: url.searchParams.get('cursor') }) as SocketCursor | undefined
            const ready: HomeMessage = {
              type: 'home.ready',
              cursor: homeHistory.cursor(),
            }
            const retained = homeHistory.since({
              cursor,
              budget: MAX_SOCKET_BYTES - Buffer.byteLength(JSON.stringify(ready)),
            })

            if (retained) {
              for (const frame of retained) {
                sendHome({ message: homeDelta({ frame }) })
              }
            } else {
              sendHome({
                message: {
                  type: 'home.snapshot',
                  cursor: homeHistory.cursor(),
                  home,
                },
              })
            }

            sendHome({ message: ready })
            homeClients.add(sendHome)
          }

          const attach = ({
            titan,
            mounted,
            page,
            subscriptionId,
          }: {
            titan: string
            mounted: MountedTitan
            page?: string[]
            subscriptionId?: string
          }) => {
            const client: TitanClient = {
              origin: req.headers.origin,
              get bufferedAmount() {
                return ws.bufferedAmount
              },
              get readyState() {
                return ws.readyState
              },
              OPEN: ws.OPEN,
              send({
                message,
                snapshot,
              }) {
                return send({
                  snapshot,
                  message: scoped || titan !== primary ? {
                    ...message,
                    scope: titan,
                    subscription: subscriptionId,
                  } : message,
                })
              },
              terminate() {
                ws.terminate()
              },
            }
            const subscription = mounted.connect({
              ws: client,
              page,
            })
            subscriptions.set(
              titan,
              subscription,
            )
          }

          const subscribe = async ({
            titan,
            page,
            subscriptionId,
          }: {
            titan: string
            page?: string[]
            subscriptionId?: string
          }) => {
            subscriptions.get(titan)?.close()
            subscriptions.delete(titan)
            const generation = Symbol()
            attaching.set(
              titan,
              generation,
            )

            try {
              await open({ id: titan })

              if (attaching.get(titan) === generation && ws.readyState === ws.OPEN) {
                attaching.delete(titan)
                attach({
                  titan,
                  mounted: served.get(titan)!,
                  page,
                  subscriptionId,
                })
              }
            } catch (error) {
              if (attaching.get(titan) === generation && ws.readyState === ws.OPEN) {
                attaching.delete(titan)
                send({
                  message: {
                    type: 'scope-error',
                    scope: titan,
                    subscription: subscriptionId,
                    error: (error as Error).message,
                    code: error instanceof TitanError ? error.code : 'UNKNOWN',
                  },
                })
              }
            }
          }

          ws.on(
            'error',
            () => ws.close(),
          )
          ws.on(
            'close',
            () => {
              homeClients.delete(sendHome)
              outbox.close()
              attaching.clear()
              subscriptions.forEach(subscription => subscription.close())
              subscriptions.clear()
            },
          )
          ws.on(
            'message',
            data => {
              const text = data.toString()
              const message = parseMessage({ text })

              if (Buffer.byteLength(text) > messageLimit({ name: message?.name })) {
                ws.close(MESSAGE_TOO_BIG)

                return
              }

              if (message?.type === 'ping') {
                send({ message: { type: 'pong' } })

                return
              }

              if (message?.type === 'log') {
                logPageLines({ value: message.lines })

                return
              }

              const titan = message?.scope === undefined ? primary : message.scope

              if (typeof titan !== 'string' || !TITAN_ID.test(titan)) {
                send({
                  message: {
                    type: 'error',
                    id: typeof message?.id === 'string' ? message.id : null,
                    error: 'Invalid Titan scope',
                    code: 'VALIDATION_ERROR',
                  },
                })

                return
              }

              if (message?.type === 'subscribe') {
                void subscribe({
                  titan,
                  page: pageArgs({ value: message.page }),
                  subscriptionId: typeof message.subscription === 'string' ? message.subscription : undefined,
                })
              } else if (message?.type === 'unsubscribe') {
                attaching.delete(titan)
                subscriptions.get(titan)?.close()
                subscriptions.delete(titan)
              } else {
                const subscription = subscriptions.get(titan)

                if (subscription) {
                  subscription.receive({ message })
                } else {
                  send({
                    message: {
                      type: 'error',
                      scope: titan,
                      id: typeof message?.id === 'string' ? message.id : null,
                      error: 'Subscribe to this Titan before sending commands',
                      code: 'NOT_RUNNING',
                    },
                  })
                }
              }
            },
          )
          attach({
            titan: primary,
            mounted: mount,
            page: pageArgs({ value: parseJson({ text: url.searchParams.get('page') }) }),
            subscriptionId: url.searchParams.get('subscription') ?? undefined,
          })
        },
      )
    },
  )

  const bound = httpSocket ? port : (http.address() as { port: number }).port

  if (!httpSocket) {
    runningComputer.url = `http://127.0.0.1:${bound}`
  }

  const serverUrl = `http://127.0.0.1:${bound}/`

  for (const host of [
    `127.0.0.1:${bound}`,
    `localhost:${bound}`,
  ]) {
    hosts.add(host)
    origins.add(`http://${host}`)
  }

  // A folder can appear before its Titan's first write commits; the Titan is served once it has.
  const watchMissingLog = ({ id }: { id: string }) => {
    if (closed || pendingLogs.has(id)) {
      return
    }

    const stop = () => {
      clearInterval(timer)
      pendingLogs.delete(id)
    }

    const ready = () => background({
      name: 'Titan discovery',
      run: () => {
        if (closed || !titanExists({ titanId: id })) {
          return
        }

        stop()
        mountAll()
      },
    })

    pendingLogs.set(
      id,
      stop,
    )
    const timer = setInterval(
      ready,
      CREATION_POLL_MS,
    )
    timer.unref()
    ready()
  }

  const removalPending = ({ id }: { id: string }) =>
    titanExists({ titanId: id }) && loadTitan({ titanId: id }).state.config?.removing === true

  const mount = async ({ id }: { id: string }): Promise<MountedTitan> => {
    if (removalPending({ id })) {
      throw new TitanError({
        message: `Titan removal is pending: ${id}`,
        code: 'CONFLICT',
      })
    }

    const known = mounts.get(id)

    if (known) {
      return known
    }

    if (closed) {
      throw new TitanError({
        message: 'the server is stopping',
        code: 'NOT_RUNNING',
      })
    }

    const opening = performance.now()

    const openTitan = () => {
      const opened = startupPhase({
        name: 'titan.open',
        titanId: id,
      })

      return mountOwnedTitan({
        titanId: id,
        url: `http://127.0.0.1:${bound}/titan/${id}/`,
        open,
        titansChanged,
        factsChanged: hypnos.factsChanged,
        options: {
          ...options,
          runner: () => usesRunnerOnceSettingsAreRead() ? runner : undefined,
        },
      }).finally(() => opened())
    }

    const started = startingTitans.has(id)
      ? startup.during({ run: openTitan })
      : openTitan()
    mounts.set(
      id,
      started,
    )
    started.then(
      m => {
        // Loading the Titan from its rows and starting its host, the start-up cost that grows with a Titan.
        log({
          operation: 'titan.open',
          titanId: id,
          ms: performance.now() - opening,
        })
        pendingLogs.get(id)?.()

        if (!closed) {
          served.set(
            id,
            m,
          )
          delete skipped[id]
          titansChanged()
        }
      },
      (error: Error) => {
        mounts.delete(id)
        skipped[id] = error.message

        if (error instanceof TitanError && error.code === 'NOT_FOUND') {
          watchMissingLog({ id })
        }
      },
    )

    return started
  }

  async function open({ id }: { id: string }): Promise<string> {
    if (!titanIds().includes(id)) {
      throw new TitanError({
        message: `Titan not found: ${id}`,
        code: 'NOT_FOUND',
      })
    }

    return (await mount({ id })).url
  }

  titanRemoval.replace = async ({ titanId }) => {
    const {
      folders,
      accounts,
    } = readSettingsFile().document.titans[titanId] ?? {}
    const freshId = await createTitan({
      name: '',
      folders,
      accounts,
    })
    await open({ id: freshId })

    return freshId
  }

  titanRemoval.close = async ({ titanId }) => {
    served.delete(titanId)
    const mounted = mounts.get(titanId)

    if (mounted) {
      const openTitan = await mounted
      served.delete(titanId)
      await openTitan.close({ permanent: true })
    } else {
      const stopping = trackChildren({ titanId }).stopAll()
      unmountedStops.add(stopping)

      try {
        await stopping
      } finally {
        unmountedStops.delete(stopping)
      }
    }
  }

  titanRemoval.finished = ({ titanId: removedId }) => {
    served.delete(removedId)
    mounts.delete(removedId)

    if (importing) {
      return
    }

    const activeIds = titanIds()

    const primaryUnavailable = !activeIds.includes(removedId) || removalPending({ id: removedId })

    if (titanId === removedId && primaryUnavailable) {
      titanId = activeIds.find(id => !removalPending({ id })) ?? titanId
    }

    mountAll()
    titansChanged()
  }

  let named: MountedTitan

  const recordSkippedTitan = ({
    id,
    error,
    before,
  }: {
    id: string
    error: unknown
    before?: string
  }) => {
    const reason = error instanceof Error ? error.message : String(error)
    skipped[id] = reason

    if (reason !== before) {
      log({
        level: 'warn',
        operation: 'titan.skipped',
        titanId: id,
        error,
      })
    }
  }

  const mountDiscoveredTitan = async ({ id }: { id: string }) => {
    const before = skipped[id]

    try {
      if (!removalPending({ id })) {
        await mount({ id })
      }
    } catch (error) {
      recordSkippedTitan({
        id,
        error,
        before,
      })
    }
  }

  async function waitForTitanRestore({ titanId: id }: { titanId: string }): Promise<void> {
    const restoring = mounts.get(id)

    if (closed || !restoring || served.has(id)) {
      return
    }

    const restoreFinished = Promise.allSettled([restoring])
    const deadline = Promise.withResolvers<never>()
    const timer = setTimeout(
      () => deadline.reject(new TitanError({
        message: `Titan ${id} is still being restored after a restart; nothing was done, so try again`,
        code: 'NOT_RUNNING',
      })),
      options.commandRestoreTimeoutMs ?? COMMAND_RESTORE_TIMEOUT_MS,
    ).unref()

    try {
      await Promise.race([
        restoreFinished,
        deadline.promise,
      ])
    } finally {
      clearTimeout(timer)
    }
  }

  const mountAll = () => {
    if (importing) {
      return
    }

    for (const id of titanIds()) {
      if (closed || mounts.has(id)) {
        continue
      }

      void mountDiscoveredTitan({ id })
    }
  }

  const titans = titansDir()
  mkdirSync(
    titans,
    { recursive: true },
  )
  const watcher = watchPath({
    path: titans,
    changed: mountAll,
    interval: CREATION_POLL_MS,
  })
  let upgradeChannel = readSettings().settings.upgradeChannel
  let upgradeCheckId = 0
  let coming: {
    target: string
    changes: Changelog
  } | undefined
  const upgradeCheckNow = options.upgradeCheckNow ?? Date.now
  let upgradeCheckStartedAt = -Infinity
  let upgradeChecksRunning = 0

  const runUpgradeCheck = async ({
    root,
    checkId,
  }: {
    root: string
    checkId: number
  }) => {
    const checked = await upgradeAvailable({
      root,
      channel: upgradeChannel,
    })
    const target = checked?.available ? checked.target : undefined

    if (target && coming?.target !== target) {
      const changes = await comingChanges({
        root,
        target,
      })

      if (closed || checkId !== upgradeCheckId) {
        return
      }

      coming = changes && {
        target,
        changes,
      }
    }

    const superseded = checkId !== upgradeCheckId

    if (closed || superseded || checked === undefined) {
      return
    }

    upgradeStatus = {
      available: checked.available,
      checkedAt: new Date().toISOString(),
      target,
      coming: target && coming?.target === target ? coming.changes : undefined,
    }
    publishHome()
  }

  const checkUpgrade = () => {
    if (!options.upgradeRoot) {
      return
    }

    const root = options.upgradeRoot
    const checkId = ++upgradeCheckId
    upgradeCheckStartedAt = upgradeCheckNow()
    upgradeChecksRunning++
    background({
      name: 'upgrade check',
      run: async () => {
        try {
          await runUpgradeCheck({
            root,
            checkId,
          })
        } finally {
          upgradeChecksRunning--
        }
      },
    })
  }

  upgradeCheck.ask = () => {
    if (!options.upgradeRoot) {
      return { check: 'none: this Othrys has no upgrade folder' }
    }

    if (upgradeChecksRunning > 0) {
      return { check: 'none: a check is running' }
    }

    if (upgradeCheckNow() - upgradeCheckStartedAt <= UPGRADE_RECHECK_MS) {
      return { check: 'none: a check started in the last 5 minutes' }
    }

    checkUpgrade()

    return { check: 'started' }
  }

  let appliedRevision = readSettings().revision

  const syncSettings = ({ filename }: { filename?: string } = {}) => {
    if (filename && filename !== basename(settingsPath())) {
      return
    }

    const {
      revision,
      settings,
    } = readSettings()

    if (closed) {
      return
    }

    if (revision !== appliedRevision) {
      appliedRevision = revision
      openedNativeHome()?.applySettings()
      hypnos.flushNotices()
      allowedHosts = settings.allowedHosts
      serverLogs.apply({ settings })
      served.forEach(m => m.settings())
    }

    if (settings.upgradeChannel !== upgradeChannel) {
      upgradeChannel = settings.upgradeChannel
      upgradeStatus = null
      checkUpgrade()
    }

    publishHome()
  }

  const stopSettingsChanges = onSettingsChange({
    listener: ({
      before,
      after,
      actor,
      at,
    }) => {
      keepAgentsAtWork({
        before,
        after,
        actor,
        at,
      })
      computer.settingsChanged({
        before,
        after,
      })
      background({
        name: 'computer settings notice',
        run: () => tellOwner({
          before,
          after,
          actor,
          titans: [...served.keys()],
        }),
      })

      if (actor === HAND_EDIT) {
        background({
          name: 'settings hand edit',
          run: () => recordProjectChanges({
            before,
            after,
            meta: {
              actor,
              at,
            },
          }),
        })
      }
    },
  })
  const settingsWatcher = watchPath({
    path: dirname(settingsPath()),
    changed: syncSettings,
    interval: CREATION_POLL_MS,
  })
  // KEEP: macOS restarts the folder watches of a process when one opens, and never reports what changed meanwhile.
  const settingsPoll = pollPath({
    path: settingsPath(),
    changed: syncSettings,
    interval: CREATION_POLL_MS,
  })
  const stopNotifications = onNotificationPageChange({ changed: titansChanged })
  const stopAccounts = onAccountsChanged({ changed: titansChanged })
  const stopRunningOut = onAccountsChanged({
    changed: () => background({
      name: 'accounts running out',
      run: tellAccountsRunningOut,
    }),
  })
  const stopMemory = onMemoryChange({
    changed: () => {
      if (!closed) {
        publishHome()
      }
    },
  })
  const factChanges = new AbortController()
  watchFactChanges({
    changed: hypnos.factsChanged,
    titansChanged,
    closing: factChanges.signal,
  })
  const stopHeat = onHeatChange({
    changed: () => {
      if (!closed) {
        publishHome()
      }
    },
  })
  const heat = setInterval(
    () => background({
      name: 'machine heat',
      run: checkHeat,
    }),
    options.heatCheckMs ?? HEAT_CHECK_MS,
  ).unref()
  const clockCheck = setInterval(
    createClockJumpCheck({ jumped: schedulesChanged }),
    options.clockCheckMs ?? CLOCK_CHECK_MS,
  ).unref()
  const accountCheck = setInterval(
    () => background({
      name: 'accounts at work',
      run: checkAccountsAtWork,
    }),
    options.accountCheckMs ?? ACCOUNT_CHECK_MS,
  ).unref()
  const retry = setInterval(
    () => {
      background({
        name: 'Hypnos delivery',
        run: hypnos.checkDue,
      })
      background({
        name: 'mount Titans',
        run: mountAll,
      })
      background({
        name: 'memory refresh',
        run: memory.refresh,
      })
      background({
        name: 'settings refresh',
        run: syncSettings,
      })
    },
    RETRY_MS,
  ).unref()
  let upgradeTimer: NodeJS.Timeout | undefined
  let diskCleanupTimer: NodeJS.Timeout | undefined = undefined
  let reclaimingDisk: Promise<void> | undefined

  const reclaimDisk = () => {
    if (closed || reclaimingDisk) {
      return
    }

    const reclaim = async () => {
      if (options.upgradeRoot) {
        await reclaimInactiveBuilds({
          root: options.upgradeRoot,
          stopped: () => closed,
        })
      }

      await backupRetention?.check({ stopped: () => closed })
    }

    const started = performance.now()
    reclaimingDisk = reclaim().catch(error => {
      log({
        operation: 'home.disk-cleanup',
        level: 'warn',
        error,
        ms: performance.now() - started,
      })
    })
      .finally(() => {
        reclaimingDisk = undefined
      })

    return reclaimingDisk
  }

  const close = async ({ restarting }: { restarting?: boolean } = {}) => {
    const stopping = performance.now()
    closed = true
    keepNativeHomeClosed()
    log({
      operation: 'server.stop',
      status: 'started',
    })
    startup.finish({ status: 'cancelled' })
    releaseRestarts()

    if (runningVoice.service === voice) {
      runningVoice.service = undefined
    }

    if (runningComputer.service === computer) {
      runningComputer.service = undefined
      runningComputer.url = undefined
    }

    // KEEP: Left first, so closing the Titans does not close their agents.
    if (restarting) {
      await runner.leave()
    }

    const deadline = Date.now() + BACKGROUND_STOP_MS
    await waitForWork({
      work: {
        'voice server': voice.close({ restarting }),
        'computer driver': computer.close(),
        'runner connections': runnerHub?.close(),
      },
      deadline,
    })
    titanRemoval.replace = undefined
    titanRemoval.close = undefined
    titanRemoval.finished = undefined
    upgradeCheck.ask = undefined
    watcher.close()
    settingsWatcher.close()
    settingsPoll.close()
    stopSettingsChanges()
    memory.close()
    stopHypnos()
    await hypnos.close()
    stopMemory()
    stopNotifications()
    stopAccounts()
    stopRunningOut()
    stopHeat()
    factChanges.abort()
    clearInterval(heat)
    clearInterval(clockCheck)
    clearInterval(accountCheck)
    clearInterval(retry)
    clearInterval(upgradeTimer)
    clearInterval(diskCleanupTimer)
    await waitForWork({
      work: { 'disk cleanup': reclaimingDisk },
      deadline,
    })
    backupRetentionAction({ action: 'stop' })
    pendingLogs.forEach(stop => stop())

    try {
      await Promise.allSettled(unmountedStops)
      const settled = await Promise.allSettled([...mounts].map(async ([
        id,
        mounting,
      ]) => ({
        id,
        mounted: await mounting,
      })))
      const open = settled.flatMap(result => result.status === 'fulfilled' ? [result.value] : [])

      // Every Titan finishes its cleanup before the claim goes, even when one of them fails.
      await Promise.all(open.map(async ({
        id,
        mounted,
      }) => {
        try {
          await mounted.close({ deadline })
        } catch (error) {
          log({
            level: 'error',
            operation: 'titan.close',
            titanId: id,
            error,
          })
        }
      }))
    } finally {
      if (!restarting) {
        await runner.close()
      }

      for (const ws of wss.clients) {
        ws.terminate()
      }

      wss.close()
      http.closeAllConnections()
      await new Promise(r => http.close(r))
      rmSync(
        infoPath(),
        { force: true },
      )
      log({
        operation: 'server.stop',
        status: 'finished',
        ms: performance.now() - stopping,
      })
      await flushLogs()
      serverLogs.close()

      try {
        if (options.upgradeRoot) {
          activatePendingBuild({ root: options.upgradeRoot })
        }
      } finally {
        releaseClaim()
      }
    }
  }

  try {
    const runnerPort = readSettings().settings.runnerPort

    if (runnerPort > 0) {
      runnerHub = await listenForRunners({
        port: runnerPort,
        version: installedVersion(),
      })
    }

    for (const id of titanIds()) {
      try {
        if (removalPending({ id })) {
          await finishTitanRemoval({ id })
        }
      } catch (error) {
        log({
          level: 'error',
          operation: 'titan.remove',
          titanId: id,
          error,
        })
      }
    }

    for (const id of titanIds()) {
      try {
        await recoverOwnerCommands({ titanId: id })
      } catch (error) {
        log({
          level: 'warn',
          operation: 'approval.recover',
          titanId: id,
          error,
        })
      }
    }

    const removedOrPending = ({ id }: { id: string }) => {
      if (!titanExists({ titanId: id })) {
        return false
      }

      const config = loadTitan({ titanId: id }).state.config

      return config?.removed === true || config?.removing === true
    }

    if (removedOrPending({ id: titanId })) {
      const activeId = titanIds().find(id => {
        try {
          return !removedOrPending({ id })
        } catch (error) {
          recordSkippedTitan({
            id,
            error,
            before: skipped[id],
          })

          return false
        }
      })

      if (!activeId) {
        throw new TitanError({
          message: 'No active Titan is available',
          code: 'NOT_FOUND',
        })
      }

      titanId = activeId
    }

    named = await mount({ id: titanId })

    if (!removedOrPending({ id: 'default' })) {
      await mount({ id: 'default' })
    }

    importing = false
    checkUpgrade()
    upgradeTimer = setInterval(
      checkUpgrade,
      UPGRADE_CHECK_MS,
    ).unref()

    replaceFile({
      path: infoPath(),
      text: JSON.stringify({
        pid: process.pid,
        port: bound,
        url: serverUrl,
        socket: named.socket,
        httpSocket,
        service: isService,
        serveArgs: process.argv[2] === 'serve' ? process.argv.slice(3) : undefined,
      } satisfies ServerInfo),
    })
  } catch (error) {
    backupRetentionAction({ action: 'failed' })
    startup.finish({
      status: 'failed',
      error,
    })
    await close({ restarting: true })
    throw error
  }

  log({
    operation: 'server.start',
    // Other lines leave the process id out; this one says which process the lines after it come from.
    pid: process.pid,
    ms: performance.now() - starting,
  })

  background({
    name: 'first sign-ins',
    run: readFirstSignIns,
  })

  const startOver = Promise.withResolvers<void>()
  const taskDaysReady = fillRanDays({
    startOver: startOver.promise,
    calmMs: options.calmAfterStartMs ?? CALM_AFTER_START_MS,
    stopped: () => closed,
  })
  background({
    name: 'hypnos.steering',
    run: async () => {
      await taskDaysReady
      hypnos.activityFilled()
    },
  })

  background({
    name: 'startup completion',
    run: async () => {
      if (!closed) {
        await Promise.all([...startingTitans].map(id => mountDiscoveredTitan({ id })))
      }

      await runner.closeUnclaimed()
      startup.finish({ status: 'ready' })

      if (!closed) {
        backupRetentionAction({ action: 'ready' })
      }

      startingTitans.clear()
      startOver.resolve()
    },
  })

  background({
    name: 'voice server',
    run: async () => {
      if (!closed && !readSettings().settings.voice.serverUrl) {
        await voice.resume()
      }
    },
  })
  keepDriverCurrent()

  background({
    name: 'othrys-vitals update',
    run: async () => {
      if (!closed) {
        await updateProgram()
        void tellRunsOfBefore()
        await startOver.promise
        await readChartsAhead()
      }
    },
  })

  background({
    name: 'old build cleanup',
    run: reclaimDisk,
  })
  diskCleanupTimer = setInterval(
    () => background({
      name: 'old build cleanup',
      run: reclaimDisk,
    }),
    options.diskCleanupMs ?? RETRY_MS,
  ).unref()

  background({
    name: 'old document pages cleanup',
    run: clearOldPages,
  })

  background({
    name: 'settle new Titans',
    run: settleNewTitans,
  })

  return {
    port: bound,
    url: serverUrl,
    socket: named.socket,
    skipped: { ...skipped },
    open,
    close,
  }
}
