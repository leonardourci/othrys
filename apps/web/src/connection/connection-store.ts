import { receiveSchedules } from '#web-schedules/resource.ts'
import { receiveNotifications } from '#web-notifications/resource.ts'
import { notificationPagePath } from '#notifications/browser-contract.ts'
import { receiveDrafts } from '#web-chat/chat-drafts.ts'
import { withDefaults } from '#settings/settings.ts'
import { createThreadReceiver } from '#chat/thread-receive.ts'
import type { TitanState } from '#store/model.ts'
import type { TitanSummary } from '#connection/server-titans.ts'
import { emptyTitan } from '#store/empty-titan.ts'
import { saveEventId,savedReply,type SaveCommand } from '#connection/save-receipts.ts'
import type { ServerMessage } from '#connection/server-transport.ts'
import { titanConfig } from '#titan/config.ts'
import { TITAN_CARD } from '#titan/identity.ts'
import type { TitanQueue } from '#titan/wakes.ts'
import type { UpgradeStatus } from '#upgrade/model.ts'
import type { MemoryFile } from '#memory/files.ts'
import { receiveHypnos } from '#web-hypnos/resource.ts'
import { receiveDispatch } from '#web-accounts/dispatch-resource.ts'
import { receiveModelNames } from '#web-accounts/model-names.ts'
import { receiveComputer } from '#web-computer/uses.ts'
import { receiveHotMachines } from '#web-machines/hot-machines.ts'
import { receiveAccounts } from '#web-accounts/use-account-readings.ts'
import { readSavedCommands,saveCommands } from '#web-chat/outbox.ts'
import { sharedSettings } from '#web-settings/shared-settings.ts'
import { SETTINGS_PATH, moveOldSettingsAddress, sectionOf, settingsOrigin, titanInPath } from '#web-settings/section-route.ts'
import { CommandFailure,createPendingResource } from '#web-shared/pending-intents.ts'
import { createPendingTurns, pendingTurns } from '#web-agents/pending-turns.ts'
import type { Creation,Request,Scope } from './connection-model.ts'
import { reconnectDelay,retainedReadings,withChanges } from './connection-protocol.ts'
import { createConnectionRequests } from './connection-requests.ts'
import { createSendTimings } from '#web-app/send-timings.ts'
import { createChatOpenTimings } from '#web-app/chat-open-timings.ts'
import { timeUIFlow } from '#web-app/ui-metrics.ts'
import { dropSnapshots, save } from './connection-storage.ts'
import { createTitanCreation } from '#web-titan/titan-creation.ts'
import { applyPageChanges, pageChanges, type HomePage, type StartingPage } from '#connection/socket-state.ts'
import type { SocketCursor } from '#connection/socket-history.ts'
import { log, setLogMode, startPageLog, takeFrames } from '#web-app/log.ts'
import { pendingTitan } from './pending-state.ts'
import { shouldReload } from '#web-app/view.ts'
import { hasUnfinished } from '#web-shared/unfinished.ts'
import { newerVersionWaits } from '#web-shared/newer-version.ts'
import { shareUnchangedBranches } from '#web-shared/stable.ts'

const HEARTBEAT_INTERVAL_MS = 3_000
const UNANSWERED_PINGS_LIMIT = 4
const RECOVERY_TIMEOUT_MS = 25_000
const TOKEN_REFRESH_TIMEOUT_MS = 5_000
const NO_TOKEN_MESSAGE = 'This page has no connection token. Reload to connect.'
const OTHER_INSTALLATION_MESSAGE =
  'This address now serves another Othrys installation. Reload to continue.'
const PERMANENT_SCOPE_ERRORS = new Set([
  'NOT_FOUND',
  'VALIDATION_ERROR',
  'FORBIDDEN',
  'UNAUTHORIZED',
  'OWNER_ONLY',
])

const RELOAD_RETRY_MS = 1000
const RETRIES_BEFORE_NOTICE = 3

const typingInField = () => {
  const field = document.activeElement

  return field instanceof HTMLTextAreaElement && field.value !== ''
    && field.getAttribute('aria-multiline') === 'false'
}

const inOutbox = ({ request }: { request: Request }) => request.name === 'titan-agent'
  || request.name === 'titan' && request.args[0] === 'send' && !!request.saveId

const routePage = () => SETTINGS_PATH.test(location.pathname) ? 'settings' : 'titan'

const emptyQueue = (): TitanQueue => ({
  waiting: [],
  reading: [],
})

export function createTitanConnection() {
  const origin = location.origin
  const installation = document.querySelector<HTMLMetaElement>('meta[name=othrys-installation]')?.content
    ?? document.querySelector<HTMLMetaElement>('meta[name=othrys-titan]')?.content ?? ''
  const namespace = `${origin}:${installation}`
  moveOldSettingsAddress()
  const initialId = titanInPath({ pathname: location.pathname })
    ?? titanInPath({ pathname: settingsOrigin() ?? '' })
    ?? titanInPath({ pathname: new URL(document.baseURI).pathname })
    ?? 'default'
  const scopes = new Map<string, Scope>()
  const requests = new Map<string, Request>()
  const listeners = new Set<() => void>()
  const creationKey = `othrys:${namespace}:titan-creations`
  const selectedKey = `othrys:${namespace}:selected-creation`
  const creations = new Map<string, Creation>()
  let selected = initialId
  let socket: WebSocket | null = null
  let physicalTitan: string | null = null
  let listed = false
  let active = false
  let offline = false
  let reloadError = ''
  let generation = 0
  let attempt = 0
  // The socket's attempts that failed since it was last open; an outage logs once, and the open line after it counts them.
  let failures = 0
  let received = Date.now()
  let unansweredPings = 0
  let reconnect: ReturnType<typeof setTimeout> | undefined
  let upgrade: UpgradeStatus | undefined
  let memory: MemoryFile[] = []
  let home: HomePage | undefined
  let homeCursor: SocketCursor | undefined
  let homeReady = false
  let receivedLiveHome = false
  let starting = false
  let startWaitsFor: string | undefined
  let watchdog: ReturnType<typeof setInterval> | undefined
  let staleSince: number | undefined
  let reloadTimer: ReturnType<typeof setInterval> | undefined

  const titans = createPendingResource<TitanSummary[], TitanSummary>({
    scope: `${namespace}/titans`,
    confirmed: [],
    adapter: {
      project: ({
        state,
        patch,
      }) => [
        ...state.filter(titan => titan.id !== patch.id),
        patch,
      ],
      represented: ({
        state,
        intent,
      }) => state.some(titan => titan.creationAttempt === intent.patch.creationAttempt),
    },
  })

  const sendTimings = createSendTimings()
  const chatOpens = createChatOpenTimings({ thread: ({ titanId }) => scopes.get(titanId)?.thread })

  // Arrows reach functions declared below; accessors share the live socket, selection and listing.
  const {
    command,
    flush,
    respond,
    disconnectRequests,
  } = createConnectionRequests({
    connection: {
      get socket() {
        return socket
      },
      get starting() {
        return starting
      },
    },
    requests,
    titans,
    publish: () => publish(),
    subscribe: ({ scope }) => subscribe({ scope }),
    persistSaves: ({ scope }) => persistSaves({ scope }),
    send: ({ message }) => send({ message }),
    updateTitans: ({ rows }) => updateTitans({ rows }),
    sendTimings,
  })
  const {
    updateTitans,
    attemptCreation,
    create,
    restoreCreations,
  } = createTitanCreation({
    connection: {
      get selected() {
        return selected
      },
      // eslint-disable-next-line othrys/object-params -- JavaScript setter contract.
      set selected(value) {
        selected = value
      },
      get listed() {
        return listed
      },
      // eslint-disable-next-line othrys/object-params -- JavaScript setter contract.
      set listed(value) {
        listed = value
      },
    },
    scopes,
    requests,
    creations,
    titans,
    namespace,
    creationKey,
    selectedKey,
    scopeFor: ({ id }) => scopeFor({ id }),
    selection: () => selection(),
    publish: () => publish(),
    subscribe: ({ scope }) => subscribe({ scope }),
    command,
  })

  const scopeFor = ({ id }: { id: string }): Scope => {
    const existing = scopes.get(id)

    if (existing) {
      return existing
    }

    const summary = titans.snapshot().view.find(titan => titan.id === id)
    const identity = summary?.identity ?? (id === initialId
      ? document.querySelector<HTMLMetaElement>('meta[name=othrys-titan]')?.content ?? id : id)
    const threads = createThreadReceiver()
    const scope: Scope = {
      id,
      identity,
      viewKey: id,
      resource: pendingTitan({
        scope: `${namespace}/titan/${id}/`,
        confirmed: emptyTitan(),
      }),
      turns: createPendingTurns({ scope: `${namespace}/titan/${id}/turns` }),
      hasSnapshot: false,
      ready: false,
      subscribed: false,
      subscription: null,
      failed: false,
      restoredSaves: false,
      error: '',
      loadError: '',
      subscriptionAttempt: 0,
      threads,
      get thread() {
        return threads.read({ card: TITAN_CARD })
      },
      queue: emptyQueue(),
      spend: {},
      usage: {},
      latest: {},
      actions: {},
      leases: 0,
      command: ({
        name,
        args,
        onChecking,
        ownedByMessage,
      }) => {
        if (name === 'page') {
          scope.page = args

          if (starting) {
            void readStarting({
              version: generation,
              scopeId: scope.id,
            })
          }

          const cards = args.filter((
            _,
            index,
          ) => args[index - 1] === '--card')
          scope.threads.retain({ cards })
          sendTimings.discardClosedChatBubbleTimings({
            titanId: scope.id,
            cards,
          })
          // Losing this send is safe: every subscribe sends scope.page again.
          command({
            scope,
            name,
            args,
          }).catch(() => {})

          return openCards({
            scope,
            refs: args.filter((
              _,
              index,
            ) => args[index - 1] === '--card'),
          })
        }

        return command({
          scope,
          name,
          args,
          onChecking,
          ownedByMessage,
        })
      },
    }

    scope.command.titanId = id

    scope.command.retain = () => {
      scope.leases++

      return () => {
        scope.leases--
        releaseInactive()
      }
    }

    scopes.set(
      id,
      scope,
    )

    for (const intent of scope.resource.snapshot().intents) {
      if ([
        'confirmed',
        'refused',
      ].includes(intent.stage) || intent.delivery !== 'idempotent'
        || requests.has(intent.id)) {
        continue
      }

      requests.set(
        intent.id,
        {
          id: intent.id,
          scope,
          name: intent.patch.name,
          args: intent.patch.args,
          optimistic: true,
          dependencies: intent.dependencies,
          saveId: saveEventId({
            command: {
              type: 'command',
              id: intent.id,
              ...intent.patch,
            },
          }),
          retry: true,
          checking: intent.stage === 'unknown',
          sent: false,
          unconfirmed: () => {},
          resolve: () => {},
          reject: ({ error }) => {
            scope.error = error.message
          },
        },
      )
    }

    return scope
  }

  const shell = ({ scope }: { scope: Scope }): TitanState => {
    const state = emptyTitan()
    const summary = titans.snapshot().view.find(titan => titan.id === scope.id)

    return {
      ...state,
      config: {
        ...titanConfig({
          state,
          id: scope.id,
        }),
        name: summary?.name ?? '',
      },
    }
  }

  const selection = () => scopeFor({ id: selected })

  const shown = new Map<string, {
    view: TitanState
    spend: Scope['spend']
    usage: Scope['usage']
    state: TitanState
  }>()

  // Live spend and usage join only their own cards, so every other card keeps its identity between publishes.
  const liveView = ({
    scope,
    view,
  }: {
    scope: Scope
    view: TitanState
  }): TitanState => {
    const previous = shown.get(scope.id)
    const sameReadings = previous !== undefined && previous.spend === scope.spend
      && previous.usage === scope.usage

    if (sameReadings && previous.view === view) {
      return previous.state
    }

    const sameCards = sameReadings && previous.view.cards === view.cards
    const cards = sameCards ? previous.state.cards : { ...view.cards }

    if (!sameCards) {
      for (const id of new Set([
        ...Object.keys(scope.spend),
        ...Object.keys(scope.usage),
      ])) {
        const card = view.cards[id]

        if (card) {
          const cached = previous?.state.cards[id]
          const unchanged = previous?.view.cards[id] === card
            && previous?.spend[id] === scope.spend[id] && previous?.usage[id] === scope.usage[id]
          cards[id] = cached && unchanged ? cached : {
            ...card,
            spend: scope.spend[id],
            usage: scope.usage[id],
          }
        }
      }
    }

    const next = {
      view,
      spend: scope.spend,
      usage: scope.usage,
      state: {
        ...view,
        cards,
      },
    }

    shown.set(
      scope.id,
      next,
    )

    return next.state
  }

  const unreachable = () => !starting && offline && failures > 0

  const visible = ({ scope = selection() }: { scope?: Scope } = {}) => {
    const resource = scope.resource.snapshot()

    let recovery: {
      message: string
      action?: 'reload' | 'retry'
    } | null = null

    if (reloadError) {
      recovery = {
        message: reloadError,
        action: 'reload',
      }
    } else if (scope.creation && scope.failed) {
      recovery = {
        message: scope.error,
        action: 'retry',
      }
    } else if (scope.loadError) {
      recovery = { message: scope.loadError }

      if (scope.failed) {
        recovery.action = 'retry'
      }
    }

    return {
      recovery,
      starting,
      startWaitsFor,
      state: scope.hasSnapshot ? liveView({
        scope,
        view: resource.view,
      }) : shell({ scope }),
      viewKey: scope.viewKey,
      storageTitan: scope.identity,
      connected: scope.ready && socket?.readyState === WebSocket.OPEN
        && homeReady
        && resource.confirmed.seq >= (scope.expectedSeq ?? 0),
      offline: unreachable(),
      loaded: scope.hasSnapshot || scope.failed,
      loading: scope.ready || scope.failed ? '' : scope.id,
      checking: unreachable()
        && [...requests.values()].some(request => request.scope === scope && request.checking),
      creating: !!scope.creation && scope.id.startsWith('pending-'),
      error: scope.creation && scope.failed ? '' : scope.error,
      titanThread: scope.thread,
      taskThreads: scope.threads.workerPages(),
      titanQueue: scope.queue,
      upgrade,
      memory,
      latest: scope.latest,
      actions: scope.actions,
      pendingTurns: pendingTurns({
        resource: scope.turns,
        readThread: scope.threads.read,
        titanStatus: resource.confirmed.titanStatus,
        offline: unreachable(),
      }),
      navigation: {
        titanId: scope.id,
        search: scope.id === selected ? location.search : '',
        page: scope.id === selected ? routePage() : 'titan',
        section: scope.id === selected ? sectionOf({ pathname: location.pathname }) : '',
        titans: titans.snapshot().view.map(titan => {
          const preview = scopes.get(titan.id)?.resource.snapshot().view.config

          return preview ? {
            ...titan,
            name: preview.name,
          } : titan
        }),
      },
      edits: resource.intents,
      intents: [
        ...resource.intents,
        ...titans.snapshot().intents.filter(intent => intent.patch.id === scope.viewKey),
      ],
    }
  }

  let snapshot = visible()
  let shownWorkspaces: ReturnType<typeof visible>[] = []

  const updateWorkspaces = () => {
    const ids = new Set([
      selected,
      ...titans.snapshot().view.map(titan => titan.id),
    ])
    const previous = new Map(shownWorkspaces.map(view => [
      view.navigation.titanId,
      view,
    ]))
    const next = [...ids].map(id => shareUnchangedBranches({
      previous: previous.get(id),
      next: visible({ scope: scopeFor({ id }) }),
    }))
    const unchanged = next.length === shownWorkspaces.length
      && next.every((
        workspace,
        index,
      ) => workspace === shownWorkspaces[index])

    if (!unchanged) {
      shownWorkspaces = next
    }
  }

  updateWorkspaces()

  const metadata = () => {
    document.querySelector<HTMLMetaElement>('meta[name=othrys-titan]')?.setAttribute(
      'content',
      selection().identity,
    )
    document.querySelector('base')?.setAttribute(
      'href',
      `/titan/${selection().id}/`,
    )
  }

  const publish = () => {
    for (const request of requests.values()) {
      const intent = request.scope.resource.snapshot().intents
        .find(intent => intent.id === request.id)

      const failed = request.scope.resource.snapshot().intents.find(intent =>
        request.dependencies.includes(intent.id) && intent.stage === 'refused')

      if (failed || (intent?.stage === 'refused' && intent.error)) {
        const error = failed?.error ?? intent?.error ?? new CommandFailure({
          message: 'The prerequisite was refused. Your dependent action was not sent.',
          code: 'DEPENDENCY_REFUSED',
        })
        clearTimeout(request.timer)
        requests.delete(request.id)
        request.reject({ error })
        request.scope.error = error.message
      }
    }

    releaseInactive()
    metadata()
    const shownBefore = shownWorkspaces
    updateWorkspaces()
    const workspacesChanged = shownWorkspaces !== shownBefore
    const selectedWorkspace = shownWorkspaces.find(
      workspace => workspace.navigation.titanId === selected,
    )

    if (!selectedWorkspace) {
      throw new Error('Selected Titan has no workspace')
    }

    if (selectedWorkspace === snapshot && !workspacesChanged) {
      return
    }

    snapshot = selectedWorkspace
    listeners.forEach(listener => listener())
  }

  const saveCommand = ({ request }: { request: Request }): SaveCommand => ({
    type: 'command',
    id: request.id,
    name: request.name,
    args: request.args,
  })

  const persistSaves = ({ scope }: { scope: Scope }) => {
    const commands = [...requests.values()]
      .filter(request => request.scope === scope && inOutbox({ request }))
      .map(request => saveCommand({ request }))
    const ids = new Set(commands.map(command => saveEventId({command})))
    const retained = scope.restoredSaves ? [] : readSavedCommands({titanId: scope.identity})
      .filter(command => !ids.has(saveEventId({command})))
    saveCommands({
      titanId: scope.identity,
      commands: [
        ...retained,
        ...commands,
      ],
    })
  }

  const confirmSaves = ({ scope }: { scope: Scope }) => {
    for (const request of requests.values()) {
      if (request.scope !== scope || (!request.saveId && !request.optimistic)) {
        continue
      }

      const state = scope.resource.snapshot().confirmed
      // The page keeps no event ids, so a Titan message or agent change confirms only from its receipt.
      const receipt = savedReply({
        command: saveCommand({ request }),
        state,
      })

      if (receipt) {
        clearTimeout(request.timer)
        requests.delete(request.id)
        request.resolve({ receipt })
      }
    }

    persistSaves({ scope })
  }

  const send = ({ message }: { message: unknown }) => {
    if (socket?.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify(message))
    }
  }

  const ping = () => {
    unansweredPings++
    send({ message: { type: 'ping' } })
  }

  function releaseInactive() {
    if (socket?.readyState !== WebSocket.OPEN) {
      return
    }

    for (const scope of scopes.values()) {
      const displayed = titans.snapshot().view.some(titan => titan.id === scope.id)

      if (displayed || scope.id === selected || scope.id.startsWith('pending-')) {
        continue
      }

      if (scope.id === physicalTitan && !listed) {
        continue
      }

      const outstanding = [...requests.values()].some(request => request.scope === scope)
      const unresolved = scope.resource.snapshot().intents.some(intent => ![
        'confirmed',
        'refused',
      ].includes(intent.stage))

      if (outstanding || unresolved || scope.leases > 0) {
        continue
      }

      if (scope.subscribed) {
        send({
          message: {
            type: 'unsubscribe',
            scope: scope.id,
          },
        })
      }

      clearTimeout(scope.subscriptionTimer)
      scope.subscription = null
      scope.subscribed = false
      scope.ready = false
    }
  }

  const retrySubscription = ({ scope }: { scope: Scope }) => {
    clearTimeout(scope.subscriptionTimer)
    scope.ready = false
    scope.subscribed = false
    scope.subscription = null
    scope.failed = false
    scope.subscriptionTimer = setTimeout(
      () => {
        subscribe({ scope })
        publish()
      },
      reconnectDelay({ attempt: scope.subscriptionAttempt++ }),
    )
  }

  const watchSubscription = ({ scope }: { scope: Scope }) => {
    clearTimeout(scope.subscriptionTimer)
    scope.subscriptionTimer = setTimeout(
      () => {
        scope.loadError = 'Titan did not finish loading. Retrying automatically.'
        retrySubscription({ scope })
        publish()
      },
      RECOVERY_TIMEOUT_MS,
    )
  }

  const markStale = () => {
    if (staleSince !== undefined || ![...scopes.values()].some(scope => scope.hasSnapshot)) {
      return
    }

    staleSince = performance.now()
    log({
      operation: 'page.recovery',
      status: 'stale',
      titanId: selected,
      eventSeq: selection().resource.snapshot().confirmed.seq,
    })
  }

  const reconcileReads = () => {
    if (staleSince === undefined || !homeReady || !physicalTitan) {
      return
    }

    const waiting = [...scopes.values()].some(scope => scope.subscribed
      && (!scope.ready || !scope.hasSnapshot
        || scope.resource.snapshot().confirmed.seq < (scope.expectedSeq ?? 0)))

    if (waiting) {
      return
    }

    log({
      operation: 'page.recovery',
      status: 'reconciled',
      titanId: selected,
      eventSeq: selection().resource.snapshot().confirmed.seq,
      ms: performance.now() - staleSince,
    })
    staleSince = undefined
  }

  // A card the page is still creating has no row yet, so it is on its way rather than missing.
  const openCards = async ({
    scope,
    refs,
  }: {
    scope: Scope
    refs: string[]
  }) => {
    const shown = scope.resource.snapshot().view

    return {
      unavailable: refs.filter(ref => !shown.cards[ref] && !shown.keys[ref]),
    }
  }

  const subscribe = ({ scope }: { scope: Scope }) => {
    if (scope.id.startsWith('pending-') || scope.subscribed || scope.failed || !physicalTitan || socket?.readyState !== WebSocket.OPEN) {
      return
    }

    scope.subscribed = true
    scope.subscription = crypto.randomUUID()

    scope.ready = false
    scope.actions = {}
    watchSubscription({ scope })
    send({
      message: {
        type: 'subscribe',
        scope: scope.id,
        subscription: scope.subscription,
        // JSON drops an undefined page, so a scope that opened no cards sends none.
        page: scope.page,
      },
    })
  }

  const receiveState = ({
    scope,
    state,
  }: {
    scope: Scope
    state: TitanState
  }) => {
    const handling = performance.now()
    const first = !scope.hasSnapshot
    confirmState({
      scope,
      state,
    })
    scope.hasSnapshot = true

    if (scope.ready) {
      clearTimeout(scope.subscriptionTimer)
      scope.loadError = ''
    }

    reconcileReads()

    confirmSaves({ scope })
    publish(); flush()
    log({
      operation: 'page.update',
      detailed: !first,
      titanId: scope.id,
      name: 'socket',
      ms: performance.now() - handling,
    })
  }

  const confirmState = ({
    scope,
    state,
  }: {
    scope: Scope
    state: TitanState
  }) => {
    const before = scope.resource.snapshot().confirmed
    scope.spend = retainedReadings({
      current: scope.spend,
      before,
      after: state,
    })
    scope.usage = retainedReadings({
      current: scope.usage,
      before,
      after: state,
    })
    scope.resource.confirm({ state })
    scope.turns.confirm({ state: state.cards })
    sendTimings.turns({
      titanId: scope.id,
      intents: scope.turns.snapshot().intents,
      pending: pendingTurns({
        resource: scope.turns,
        readThread: scope.threads.read,
        titanStatus: state.titanStatus,
      }),
    })
  }

  const receive = ({ message }: { message: ServerMessage }) => {
    if (message.type === 'home.snapshot' || message.type === 'home.delta' || message.type === 'home.ready') {
      const previous = home

      if (message.type === 'home.snapshot') {
        if (previous) {
          const changes = pageChanges({
            before: previous,
            after: message.home,
          })
          home = changes ? applyPageChanges({
            before: previous,
            changes,
          }) : previous
        } else {
          home = message.home
        }

        homeCursor = message.cursor
      } else if (message.type === 'home.delta' && home && homeCursor
        && homeCursor.epoch === message.cursor.epoch && homeCursor.seq + 1 === message.cursor.seq) {
        home = applyPageChanges({
          before: home,
          changes: message.changes,
        })
        homeCursor = message.cursor
      } else if (message.type === 'home.ready' && homeCursor
        && homeCursor.epoch === message.cursor.epoch && homeCursor.seq === message.cursor.seq) {
        homeReady = true
        receivedLiveHome = true
        starting = false
        reconcileReads()
        publish()
        flush()

        return
      } else {
        homeCursor = undefined
        homeReady = false
        socket?.close()

        return
      }

      if (home) {
        updateTitans({ rows: home.titans })
        setLogMode({ mode: home.settings.settings.logs })
        sharedSettings().receive({
          state: {
            settings: {
              ...withDefaults({ stored: home.settings.settings }),
              titans: home.settings.settings.titans,
              projects: home.settings.settings.projects,
            },
            revision: home.settings.revision,
          },
        })
        upgrade = home.upgrade ?? undefined
        memory = home.memory
        receiveAccounts({ accounts: home.accounts })
        receiveHotMachines({ addresses: home.hotMachines })
        receiveComputer({ uses: home.computer })
        receiveNotifications({ notifications: home.notifications })
        receiveModelNames({ names: home.modelNames })
        receiveDispatch({ home })
        receiveHypnos({ home })

        for (const [
          id,
          page,
        ] of Object.entries(home.scopes)) {
          const scope = scopeFor({ id })

          if (page.schedules && page.schedules !== previous?.scopes[id]?.schedules) {
            receiveSchedules({
              titanId: id,
              page: page.schedules,
            })
          }

          receiveDrafts({
            titanId: id,
            drafts: page.drafts,
          })

          if (previous?.scopes[id]?.state !== page.state || !scope.hasSnapshot) {
            scope.queue = page.queue
            receiveState({
              scope,
              state: {
                ...emptyTitan(),
                ...page.state,
              },
            })
          } else if (previous.scopes[id]?.queue !== page.queue) {
            scope.queue = page.queue
          }

          subscribe({ scope })
        }
      }

      publish()

      return
    }

    if (message.type === 'pong') {
      return
    }

    if (!message.scope) {
      return
    }

    const scope = scopeFor({ id: message.scope })
    const response = 'id' in message && !!message.id

    if (physicalTitan && !response && scope.subscription !== message.subscription) {
      return
    }

    if (!scope.subscribed && !response && message.type !== 'hello') {
      return
    }

    if (message.type === 'hello' && physicalTitan && !scope.subscribed) {
      return
    }

    const normalized = scope.threads.receive({ message })
    const missedBase = !normalized || (message.type === 'receipt' && !!message.delta && !('thread' in normalized && normalized.thread))

    if (missedBase) {
      send({
        message: {
          type: 'resync',
          scope: scope.id,
        },
      })
    }

    if (!normalized) {
      return
    }

    message = normalized
    sendTimings.shown({
      titanId: scope.id,
      read: scope.threads.read,
    })

    if (message.type === 'thread') {
      publish(); flush()

      return
    }

    if (message.type === 'hello') {
      if (message.installation !== installation) {
        active = false
        scope.ready = false
        scope.failed = true
        reloadError = OTHER_INSTALLATION_MESSAGE
        clearInterval(watchdog)
        socket?.close()
        publish()

        return
      }

      if (!physicalTitan) {
        physicalTitan = scope.id
        scope.subscribed = true
        scope.subscription = message.subscription ?? null
        watchSubscription({ scope })
        subscribe({ scope: selection() })

        for (const titan of titans.snapshot().view) {
          subscribe({ scope: scopeFor({ id: titan.id }) })
        }

        for (const request of requests.values()) {
          subscribe({ scope: request.scope })
        }
      }

      scope.expectedSeq = message.stateSeq
      scope.identity = message.titanId

      if (!scope.restoredSaves) {
        for (const saved of readSavedCommands({ titanId: scope.identity })) {
          if (!requests.has(saved.id)) {
            const isMessage = saved.name === 'titan'
            void command({
              scope,
              name: saved.name,
              args: saved.args,
              savedId: saved.id,
              ownedByMessage: isMessage,
            }).catch((error: Error) => {
              if (!isMessage) {
                scope.error = error.message
                publish()
              }
            })
          }
        }

        scope.restoredSaves = true
        persistSaves({scope})
      }

      if (shouldReload({
        loaded: document.querySelector<HTMLMetaElement>('meta[name=othrys-build]')?.content,
        server: message.build,
      }) && reloadForBuild()) {
        return
      }
    } else if (message.type === 'scope-error') {
      clearTimeout(scope.subscriptionTimer)
      scope.failed = PERMANENT_SCOPE_ERRORS.has(message.code)
      scope.ready = false
      scope.subscribed = false

      if (scope.failed) {
        scope.loadError = message.error
      } else {
        log({
          level: 'warn',
          operation: 'page.recovery',
          status: 'retry',
          titanId: scope.id,
          name: message.code,
        })
        retrySubscription({ scope })
      }
    } else if (message.type === 'latest') {
      scope.spend = withChanges({
        current: scope.spend,
        changes: message.spend ?? {},
      })
      scope.usage = withChanges({
        current: scope.usage,
        changes: message.usage ?? {},
      })

      scope.latest = withChanges({
        current: scope.latest,
        changes: message.messages,
      })
      scope.actions = withChanges({
        current: scope.ready ? scope.actions : {},
        changes: message.actions,
      })

      if (scope.hasSnapshot) {
        clearTimeout(scope.subscriptionTimer)
        scope.loadError = ''
      }

      scope.subscriptionAttempt = 0
      scope.ready = true
      reconcileReads()
      scope.failed = false
      attempt = 0
    } else if ('id' in message && message.id) {
      respond({
        scope,
        id: message.id,
        message,
      })

      return
    }

    publish(); flush()
  }

  const savesWaiting = () => [...requests.values()].some(request =>
    (request.optimistic || request.creation || request.saveId)
    && !inOutbox({ request }) && !request.scope.failed)

  const reloadForBuild = () => {
    if (!hasUnfinished() && !typingInField() && !savesWaiting()) {
      clearInterval(reloadTimer)
      location.reload()

      return true
    }

    let retries = 0
    reloadTimer ??= setInterval(
      () => {
        retries += 1

        if (!reloadForBuild() && retries === RETRIES_BEFORE_NOTICE) {
          newerVersionWaits()
        }
      },
      RELOAD_RETRY_MS,
    )

    return false
  }

  const disconnected = () => {
    markStale()
    physicalTitan = null
    listed = false
    homeReady = false

    for (const scope of scopes.values()) {
      clearTimeout(scope.subscriptionTimer)
      scope.ready = false; scope.subscribed = false; scope.subscription = null
      scope.actions = {}
    }

    disconnectRequests()

    publish()
  }

  async function readStarting({
    version,
    scopeId = selected,
  }: {
    version: number
    scopeId?: string
  }): Promise<void> {
    const token = document.querySelector<HTMLMetaElement>('meta[name=othrys-token]')?.content

    if (!token || receivedLiveHome || homeReady || physicalTitan) {
      return
    }

    try {
      const url = new URL(
        '/api/startup',
        location.href,
      )
      url.searchParams.set(
        'scope',
        scopeId,
      )
      url.searchParams.set(
        'page',
        JSON.stringify(scopes.get(scopeId)?.page ?? []),
      )
      const response = await fetch(
        url,
        {
          headers: { authorization: `Bearer ${token}` },
          cache: 'no-store',
          signal: AbortSignal.timeout(TOKEN_REFRESH_TIMEOUT_MS),
        },
      )

      if (!active || version !== generation || receivedLiveHome
        || homeReady || physicalTitan || !response.ok) {
        return
      }

      const page = await response.json() as StartingPage

      if (!active || version !== generation || receivedLiveHome
        || homeReady || physicalTitan || !page.starting) {
        return
      }

      starting = true
      startWaitsFor = page.waitsFor
      receive({
        message: {
          type: 'home.snapshot',
          cursor: {
            epoch: 'starting',
            seq: 0,
          },
          home: page.home,
        },
      })

      for (const [
        id,
        threads,
      ] of Object.entries(page.threads)) {
        const scope = scopeFor({ id })

        for (const thread of threads) {
          scope.threads.receive({
            message: {
              type: 'thread',
              thread,
            },
          })
        }
      }

      publish()
    } catch {
      return
    }
  }

  const connect = () => {
    if (!active) {
      return
    }

    const token = document.querySelector<HTMLMetaElement>('meta[name=othrys-token]')?.content

    if (!token) {
      reloadError = NO_TOKEN_MESSAGE
      publish()

      return
    }

    const version = ++generation
    void readStarting({ version })
    const url = new URL(
      '/ws',
      location.href,
    )
    url.searchParams.set(
      'home',
      '1',
    )

    if (homeCursor) {
      url.searchParams.set(
        'cursor',
        JSON.stringify(homeCursor),
      )
    }

    url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:'
    url.searchParams.set(
      'token',
      token,
    )
    url.searchParams.set(
      'scoped',
      '1',
    )
    url.searchParams.set(
      'subscription',
      crypto.randomUUID(),
    )
    const primary = selection().creation && selected.startsWith('pending-') ? selection().creation!.from : selected
    url.searchParams.set(
      'scope',
      primary,
    )
    const page = scopes.get(primary)?.page

    if (page) {
      url.searchParams.set(
        'page',
        JSON.stringify(page),
      )
    }

    const ws = new WebSocket(url)
    let opened = false
    socket = ws
    received = Date.now()
    unansweredPings = 0
    const started = received
    const connecting = performance.now()

    const recover = ({ silent = false }: { silent?: boolean } = {}) => {
      if (!active || version !== generation || socket !== ws) {
        return
      }

      socket = null
      clearInterval(watchdog)
      offline = true
      ws.close()
      const repairedUnseen = opened && !silent
      failures += repairedUnseen ? 0 : 1

      if (opened || failures === 1) {
        log({
          operation: 'page.socket',
          status: opened ? 'lost' : 'failed',
          name: silent ? 'silent' : undefined,
        })
      }

      disconnected()
      clearTimeout(reconnect)
      reconnect = setTimeout(
        async () => {
          if (!opened) {
            try {
              const response = await fetch(
                location.href,
                {
                  cache: 'no-store',
                  signal: AbortSignal.timeout(TOKEN_REFRESH_TIMEOUT_MS),
                },
              )

              if (active && version === generation && response.ok) {
                const page = new DOMParser().parseFromString(
                  await response.text(),
                  'text/html',
                )
                const identity = page.querySelector<HTMLMetaElement>('meta[name=othrys-installation]')?.content
                const refreshed = page.querySelector<HTMLMetaElement>('meta[name=othrys-token]')?.content

                if (!active || version !== generation) {
                  return
                }

                if (identity === installation && refreshed) {
                  document.querySelector<HTMLMetaElement>('meta[name=othrys-token]')?.setAttribute(
                    'content',
                    refreshed,
                  )
                } else {
                  active = false
                  reloadError = NO_TOKEN_MESSAGE

                  if (identity && identity !== installation) {
                    reloadError = OTHER_INSTALLATION_MESSAGE
                  }

                  publish()

                  return
                }
              }
            } catch {
              // An unavailable page uses the same automatic backoff as its socket.
            }
          }

          if (active && version === generation) {
            connect()
          }
        },
        reconnectDelay({ attempt: attempt++ }),
      )
    }

    ws.onclose = () => recover()
    ws.onerror = () => recover()

    ws.onopen = () => {
      if (!active || version !== generation || socket !== ws) {
        return
      }

      opened = true
      offline = false
      reloadError = ''
      log({
        operation: 'page.socket',
        status: 'open',
        ms: performance.now() - connecting,
        // The attempts that failed before this open, when the socket had been down.
        count: failures > 0 ? failures : undefined,
      })
      failures = 0
      publish()
    }

    ws.onmessage = event => {
      if (!active || version !== generation || socket !== ws) {
        return
      }

      received = Date.now()
      unansweredPings = 0
      const handling = performance.now()

      try {
        const message = JSON.parse(event.data) as ServerMessage
        receive({ message })
        // Each line carries the reveal frames drawn since the last; the server's socket.send line has their size.
        const drawn = takeFrames()
        log({
          operation: 'page.update',
          detailed: true,
          titanId: message.scope,
          name: message.type,
          ms: performance.now() - handling,
          frames: drawn.frames,
          worstFrameMs: drawn.worstFrameMs,
        })
      } catch (error) {
        log({
          level: 'error',
          operation: 'page.update',
          error,
        })
        const scope = selection()
        scope.ready = false
        watchSubscription({ scope })
        send({
          message: {
            type: 'resync',
            scope: selection().id,
          },
        })
        publish()
      }
    }

    clearInterval(watchdog)
    watchdog = setInterval(
      () => {
        const handshakeStalled = !physicalTitan && Date.now() - started > RECOVERY_TIMEOUT_MS
        const silent = physicalTitan !== null && unansweredPings >= UNANSWERED_PINGS_LIMIT

        if (silent || handshakeStalled) {
          recover({ silent })
        } else {
          ping()
        }
      },
      HEARTBEAT_INTERVAL_MS,
    )
  }

  const navigate = async ({
    url,
    replace = false,
  }: {
    url: string
    replace?: boolean
  }) => {
    const started = performance.now()
    const leaving = snapshot.navigation.page
    const next = new URL(
      url,
      location.href,
    )

    const titanPage = next.pathname !== '/' && notificationPagePath({ pathname: next.pathname })
    const validPage = SETTINGS_PATH.test(next.pathname) || titanPage

    if (next.origin !== origin || !validPage) {
      throw new CommandFailure({
        message: 'Invalid Titan URL',
        code: 'VALIDATION_ERROR',
      })
    }

    const opensSettings = SETTINGS_PATH.test(next.pathname)
    const openedOver = leaving === 'settings' ? settingsOrigin() : `${location.pathname}${location.search}${location.hash}`
    const entry = opensSettings ? { settingsOrigin: openedOver } : null
    selected = titanInPath({ pathname: next.pathname }) ?? selected
    const scope = selection()

    if (scope.failed) {
      scope.loadError = ''
    }

    scope.failed = false
    save({
      key: selectedKey,
      value: null,
    })

    if (replace) {
      const kept = opensSettings || !history.state ? history.state : {
        ...history.state,
        settingsOrigin: undefined,
      }
      history.replaceState(
        kept,
        '',
        next,
      )
    } else {
      history.pushState(
        entry,
        '',
        next,
      )
    }

    const page = routePage()
    const pagePainted = page === leaving ? undefined : timeUIFlow({
      surface: 'workspace',
      titanId: selected,
      action: page === 'titan' ? `${leaving}.close` : `${page}.open`,
    })
    publish(); subscribe({ scope })
    openedChat({
      kind: 'switch',
      started,
    })

    if (pagePainted) {
      requestAnimationFrame(() => requestAnimationFrame(pagePainted))
    }
  }

  const openedChat = ({
    kind,
    started,
  }: {
    kind: 'load' | 'switch'
    started: number
  }) => chatOpens.navigated({
    titanId: routePage() === 'titan' ? selected : undefined,
    kind,
    started,
  })

  const pop = () => {
    void navigate({
      url: location.href,
      replace: true,
    })
  }

  const wake = () => {
    if (!active || document.visibilityState === 'hidden') {
      return
    }

    const stale = Date.now() - received > RECOVERY_TIMEOUT_MS

    if (socket?.readyState === WebSocket.OPEN && !stale) {
      unansweredPings = 0
      ping()

      return
    }

    reconnectNow()
  }

  const networkReturned = () => {
    if (active) {
      reconnectNow()
    }
  }

  function reconnectNow() {
    clearTimeout(reconnect)
    generation++
    const previous = socket
    socket = null
    previous?.close()
    disconnected()
    connect()
  }

  return {
    snapshot: () => snapshot,
    shownWorkspaces: () => shownWorkspaces,
    // eslint-disable-next-line othrys/object-params -- React useSyncExternalStore subscription contract.
    subscribe: (listener: () => void) => {
      listeners.add(listener)

      return () => {
        listeners.delete(listener)
      }
    },
    commandFor({ id }: { id: string }) {
      return scopeFor({ id }).command
    },
    navigate,
    select({ id }: { id: string }) {
      selected = id
      subscribe({ scope: selection() })
      publish()
    },
    create,
    retry() {
      const scope = selection()

      if (scope.creation && scope.id.startsWith('pending-')) {
        void attemptCreation({
          creation: scope.creation,
          choose: true,
        }).catch(() => {})

        return
      }

      scope.failed = false
      scope.loadError = ''
      scope.subscribed = false

      subscribe({ scope })
      publish()
    },
    dismissError() {
      selection().error = ''
      publish()
    },
    start() {
      active = true
      dropSnapshots()
      const stopLog = startPageLog({
        send: ({ lines }) => {
          if (socket?.readyState !== WebSocket.OPEN) {
            return false
          }

          socket.send(`{"type":"log","lines":[${lines.join(',')}]}`)

          return true
        },
        titan: () => selected,
        chat: () => {
          let chars = 0, messages = 0

          for (const scope of scopes.values()) {
            if (scope.thread) {
              chars += JSON.stringify(scope.thread).length
              messages += scope.thread.entries.length
            }
          }

          return {
            chars,
            messages,
          }
        },
      })
      restoreCreations()
      connect()
      addEventListener(
        'popstate',
        pop,
      )
      addEventListener(
        'pageshow',
        wake,
      )
      addEventListener(
        'online',
        networkReturned,
      )
      document.addEventListener(
        'visibilitychange',
        wake,
      )
      document.addEventListener(
        'visibilitychange',
        sendTimings.visibilityChanged,
      )
      document.addEventListener(
        'visibilitychange',
        chatOpens.visibilityChanged,
      )
      const navigationStart = 0
      openedChat({
        kind: 'load',
        started: navigationStart,
      })

      return () => {
        // First, so what the page queued goes out while its socket is still open.
        stopLog()
        active = false
        generation++
        clearTimeout(reconnect)
        clearInterval(watchdog)
        socket?.close()
        socket = null
        disconnected()

        for (const request of requests.values()) {
          clearTimeout(request.timer)
        }

        removeEventListener(
          'popstate',
          pop,
        )
        removeEventListener(
          'pageshow',
          wake,
        )
        removeEventListener(
          'online',
          networkReturned,
        )
        document.removeEventListener(
          'visibilitychange',
          wake,
        )
        document.removeEventListener(
          'visibilitychange',
          sendTimings.visibilityChanged,
        )
        document.removeEventListener(
          'visibilitychange',
          chatOpens.visibilityChanged,
        )
        chatOpens.stop()
      }
    },
  }
}
