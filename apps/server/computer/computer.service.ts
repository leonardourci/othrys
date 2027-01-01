import { setTimeout as delay } from 'node:timers/promises'
import { isDeepStrictEqual } from 'node:util'
import type { Meta } from '#cli/command-meta.ts'
import { log } from '#diagnostics/diagnostics.ts'
import type { SettingsDocument } from '#settings/file.ts'
import { loadTitan } from '#store/store.ts'
import { taskDone } from '#tasks/select.ts'
import { OTHRYS_ACTOR, PAGE_ACTOR } from '#titan/actors.ts'
import { opensAddress, pageIn, pageRowIn, stoppedInAddress, typesOnlyAddress, withoutClickOnAddress, withScheme } from './address.ts'
import { barQuery, bookmarksBar, mayHoldBar, paintedOver, withoutBar } from './bookmarks.ts'
import { isSeen, screensNow, spotBehindCorner } from './covered.ts'
import { connectDriver, DriverRefused, LinkClosed, type DriverLink, type ToolResult } from './driver-link.ts'
import { driverInstalled, readPermissions, startDriver, stopDriver } from './driver.ts'
import type { ComputerPicture, ComputerUse, WideYes } from './model.ts'
import { readIcon } from './icons.ts'
import { ownerIsIdle } from './idle.ts'
import { isBrowser, ADDRESS_QUERY, addressField, addressOf, hidesAddress, namesNoPage, holdsSites, hostOf, isClosedSite, showsOthrys, withAddress } from './never-open.ts'
import { ownAddresses } from './running.ts'
import { namesOnlyOf, PROFILES_MENU, profileInTitle, profileNamed, profilesOf, type BrowserProfile } from './profiles.ts'
import { computerOn, neverOpenEntries } from './settings.ts'
import { decisionFor, isOver, keepDecision } from './decisions.ts'
import { callFor, type OwnerInput } from './owner-input.ts'
import { ownerSaid, pressId, reachOf } from './owner-said.ts'
import { checkSteps, type OnePress, type Refusal } from './rules.ts'
import { byRow, confirmedByWindow, isWindowButton, namesControl, readRows, readSteps, rowOf, rowTextAsDriverWritesIt, usesCaret, windowButtonNames, windowInFront, withWindowButtons, type Element, type Row, type Step } from './steps.ts'
import { CUT_LIST, ofItsWindow } from './passed-on.ts'
import { readTerminal } from './terminal.ts'
import { answer, refused, TOLD } from './told.ts'
import { oneAtATime, windowTurns } from './turns.ts'
import { appNamed, appsIn, appsWithoutTitles, opensWindows, readSize, windowsIn, windowsTitled, type AppWindow, type KnownApp } from './windows.ts'
import { quoted, stepWords } from './words.ts'

const WAIT_FOR_WINDOW_MS = 45_000
const UNUSED_WINDOW_MS = 2 * 60_000
const OWNERS_TURN_MS = 30 * 60_000
const DRIVER_REST_MS = 60_000
const VIEWER_REST_MS = 3_000
const PICTURE_SIDE = 1400
const PAGE_HEARS_MS = 2_000
const SELECTED = /^Selected (.+) \(pid (\d+)\)\./
const LIVE = 'ai.cua/live'
const LONGEST_QUERY = 256
const TAB_ROLE = 'AXRadioButton'
const WINDOW_ROLE = 'AXWindow'
const MENU_ROLE = 'AXMenuBarItem'
const TAB_SUBROLE = 'AXTabButton'
const BUTTON_ROLE = 'AXButton'
const DRAWS_AGAIN_MS = 800
const WINDOW_OPENS_MS = 4_000
const WINDOW_CLOSES_MS = 1_500
const WINDOW_POLL_MS = 150
const WINDOWS_SETTLED_MS = 600
const WINDOWS_SETTLE_WITHIN_MS = 6_000
const WITHOUT_EARLIER_PICTURES = { replay: undefined }
const WINDOW_GONE = /window outside authorized app|authorized app has no visible windows|authorized process ended/
const ALL_SENT = /, 0 unattempted\b/
const UNSETTLED = 'Windows are still changing. Observe again before continuing.'
const SHOWN_WINDOW = /^Current view \d+ · window (\d+)/m
const SHOWN_VIEW = /^Current view (\d+)/m
const PAGE_COMES_MS = 4_000
const PAGE_POLL_MS = 300
const SHOWN_OF_TERMINAL = 2_000

type DriverCall = Parameters<DriverLink['tool']>[0]
type Sight = 'seen' | 'moved' | 'covered'

interface AskedOfDriver extends Record<string, unknown> {
  view?: unknown
  actions?: Record<string, unknown>[]
}

const OTHER_WINDOW_IN_FRONT = 'Another window of this app is in front on the Mac, and what you type would land there. Press “Open on the Mac” first'

interface Use {
  titanId: string
  task: string
  link?: Promise<DriverLink>
  app?: {
    name: string
    pid: number
    icon?: string
  }
  window?: number
  rows: Row[]
  pageName?: string
  seenPage?: string
  // KEEP: Safari lists no page row for a start page, Chrome one with a name.
  startPage?: {
    window: number
    page?: Row
  }
  addressBelowLongPage?: Row
  rowsFromWindow: Row[]
  whole: boolean
  isCovered?: boolean
  wholeTerminal?: Row
  query?: string
  closed?: string
  phase: ComputerUse['phase']
  line?: string
  // KEEP: The press that waits for the owner's yes, kept over the turn in which they answer.
  asks?: {
    label: string
    at: string
    answered?: true
  }
  // KEEP: The size of the picture the owner last saw while they had the window, which their presses are measured on.
  seen?: {
    width: number
    height: number
  }
  allowed: OnePress[]
  rest?: NodeJS.Timeout
}

type Place = Pick<Use, 'titanId' | 'task'>

const HELD = {
  stopped: TOLD.stopped,
  owner: TOLD.ownerHasIt,
}

const heldBecause = ({ phase }: Use) => phase === 'stopped' || phase === 'owner' ? HELD[phase] : undefined

const keyOf = ({
  titanId,
  task,
}: Place) => `${titanId}/${task}`

const named = ({
  titanId,
  task,
}: Place) => ({
  titanId,
  task,
  title: loadTitan({ titanId }).state.cards[task]?.title ?? task,
})

const textOf = ({ result }: { result: ToolResult }) => result.content
  .map(({ text }) => text)
  .filter(text => text !== undefined)
  .join('\n')

const receiptOf = ({ text }: { text: string }) => {
  const [receipt = ''] = text.split(/^(?:Windows:|Current view)/m)

  return receipt
}

const windowOf = ({ result }: { result: ToolResult }) => {
  const live = result._meta?.[LIVE] as { window?: unknown } | undefined

  const shown = SHOWN_WINDOW.exec(textOf({ result }))?.[1]

  return typeof live?.window === 'number' ? live.window : shown && Number(shown) || undefined
}

const forgetView = ({ use }: { use: Use }) => {
  use.rows = []
  use.seenPage = undefined
  use.whole = false
  use.wholeTerminal = undefined
  use.closed = undefined
}

const viewOf = ({ result }: { result: ToolResult }) => {
  const view = SHOWN_VIEW.exec(textOf({ result }))?.[1]

  return view === undefined ? undefined : Number(view)
}

const askForItsWindow = async ({
  link,
  args,
  stepped,
}: {
  link: DriverLink
  args: AskedOfDriver
  stepped?({ done }: { done: number }): void
}): Promise<ToolResult> => ofItsWindow({
  result: await link.tool({
    name: 'computer',
    args,
    stepped,
  }),
})

export type ComputerService = ReturnType<typeof createComputerService>

export function createComputerService({
  changed,
  titans,
}: {
  changed(): void
  titans(): string[]
}) {
  const uses = new Map<string, Use>()
  // KEEP: The owner's yes to more than one press lasts as long as the task's work here, over its turns.
  const yeses = new Map<string, WideYes>()
  const turns = windowTurns()
  const inTurn = oneAtATime()
  const inCalls = oneAtATime()
  let starting: Promise<void> | undefined
  // KEEP: When an agent worked in a page of Othrys. What arrived from the page meanwhile may be its own words, not the owner's.
  const typedInOthrys: {
    from: string
    to?: string
  }[] = []
  const ownWindows = new Map<string, Set<number>>()
  const windowGivenBack = new Map<string, number>()
  let viewer: Promise<DriverLink> | undefined
  let viewing = 0
  let viewerRest: NodeJS.Timeout | undefined
  let driverRest: NodeJS.Timeout | undefined
  let closed = false

  // KEEP: Stopped, taken over and let go are the owner's word or the end of a turn, so nothing a call still does goes on after them.
  const isLive = ({ use }: { use: Use }) => uses.get(keyOf(use)) === use && !heldBecause(use)

  const show = ({
    use,
    ...facts
  }: { use: Use } & Partial<Pick<Use, 'phase' | 'line' | 'asks'>>) => {
    if (!isLive({ use })) {
      throw new LinkClosed()
    }

    Object.assign(
      use,
      facts,
    )
    changed()
  }

  const startNow = ({
    askOwner = false,
    afresh = false,
  }: {
    askOwner?: boolean
    afresh?: boolean
  }) => {
    const run = async () => {
      if (afresh) {
        await stopDriver()
      }

      await startDriver({
        neverOpen: neverOpenEntries(),
        askOwner,
      })
    }

    starting = run().finally(() => {
      starting = undefined
    })

    return starting
  }

  // KEEP: One start after the other. A second one in between would bring up a driver without its window.
  // A start that failed is its own caller's to hear about; here only its end matters, and nothing awaits between it and the new one.
  const startNext = async ({ ...how }: Parameters<typeof startNow>[0]) => {
    while (starting) {
      await starting.catch(() => undefined)
    }

    await startNow(how)
  }

  const start = () => {
    clearTimeout(driverRest)

    return starting ?? startNow({})
  }

  const restDriver = () => {
    clearTimeout(driverRest)

    if (closed || [...uses.values()].some(({ link }) => link) || viewer) {
      return
    }

    driverRest = setTimeout(
      () => void stopDriver().catch(error => log({
        operation: 'computer.driver.stop',
        level: 'warn',
        error,
      })),
      DRIVER_REST_MS,
    ).unref()
  }

  const hangUpOn = ({ use }: { use: Use }) => {
    const { link } = use
    use.link = undefined
    use.rows = []
    use.wholeTerminal = undefined
    void link?.then(
      ({ close }) => close(),
      () => undefined,
    )
  }

  const closeLink = ({ use }: { use: Use }) => {
    clearTimeout(use.rest)
    hangUpOn({ use })
    use.app = undefined
    use.window = undefined
    turns.free({ by: keyOf(use) })
    restDriver()
  }

  const freshUse = ({
    titanId,
    task,
  }: Place): Use => ({
    titanId,
    task,
    rows: [],
    whole: false,
    phase: 'works',
    allowed: [],
    rowsFromWindow: [],
  })

  const letGo = ({ use }: { use: Use }) => {
    const key = keyOf(use)
    closeLink({ use })

    if (yeses.has(key)) {
      uses.set(
        key,
        {
          ...freshUse(use),
          phase: 'rests',
        },
      )
    } else {
      uses.delete(key)
    }

    changed()
  }

  // KEEP: The window stays the task's between two calls, and longer while the owner decides. What the owner took over ends only by them.
  const restUse = ({ use }: { use: Use }) => {
    clearTimeout(use.rest)

    if (!isLive({ use })) {
      return
    }

    use.rest = setTimeout(
      () => {
        if (use.asks) {
          closeLink({ use })
          changed()
        } else {
          letGo({ use })
        }
      },
      use.phase === 'asks' ? OWNERS_TURN_MS : UNUSED_WINDOW_MS,
    ).unref()
  }

  const linkOf = ({ use }: { use: Use }) => {
    use.link ??= (async () => {
      await start()
      const link = await connectDriver({
        ended: () => {
          if (use.link && uses.get(keyOf(use)) === use) {
            closeLink({ use })
          }
        },
      })

      if (!isLive({ use })) {
        link.close()

        throw new LinkClosed()
      }

      return link
    })().catch(error => {
      use.link = undefined

      throw error
    })

    return use.link
  }

  const useOf = ({ ...place }: Place): Use => {
    const key = keyOf(place)
    const known = uses.get(key)

    if (known) {
      return known
    }

    const use = freshUse(place)
    uses.set(
      key,
      use,
    )

    return use
  }

  // KEEP: A driver that a crash of Othrys left running ends too when nobody uses it.
  if (driverInstalled()) {
    restDriver()
  }

  const addIcon = async ({
    use,
    app,
  }: {
    use: Use
    app: NonNullable<Use['app']>
  }) => {
    app.icon = await readIcon({ pid: app.pid })

    if (app.icon && use.app === app) {
      changed()
    }
  }

  const isTheirs = ({ use }: { use: Use }) => ({ window }: { window: number }) =>
    window === use.window || ownWindows.get(keyOf(use))?.has(window) === true

  const isOpenedByAgent = ({ use }: { use: Use }) => use.window !== undefined
    && ownWindows.get(keyOf(use))?.has(use.window) === true

  const keepAsLatestOwn = ({
    use,
    window,
  }: {
    use: Use
    window: number
  }) => {
    const own = ownWindows.get(keyOf(use)) ?? new Set()
    own.delete(window)
    own.add(window)
    ownWindows.set(
      keyOf(use),
      own,
    )
  }

  const windowsOf = async ({ pid }: { pid?: number }): Promise<AppWindow[]> => {
    const { structuredContent } = await askViewer({
      name: 'list_windows',
      args: pid === undefined ? {} : { pid },
    })

    return windowsIn({ data: structuredContent })
  }

  const appsNow = async (): Promise<KnownApp[]> => {
    const { structuredContent } = await askViewer({
      name: 'list_apps',
      args: {},
    })

    return appsIn({ data: structuredContent })
  }

  const hasKeyboard = async ({ pid }: { pid: number }): Promise<boolean> =>
    (await appsNow()).some(app => app.active && app.pid === pid)

  // KEEP: A browser makes windows nobody sees before the one it opens, and an app that just started brings the ones of before back one by one. So the list counts once it stays the same for a while.
  const shownWindows = async ({ pid }: { pid: number }): Promise<number[]> => {
    const read = async () => (await windowsOf({ pid }))
      .filter(({ is_on_screen: isShown }) => isShown)
      .map(({ window_id: window }) => window)
      .sort((
        a,
        b,
      ) => a - b)
    const deadline = Date.now() + WINDOWS_SETTLE_WITHIN_MS
    let shown = await read()
    let since = Date.now()

    while (Date.now() - since < WINDOWS_SETTLED_MS && Date.now() < deadline) {
      await delay(WINDOW_POLL_MS)
      const now = await read()

      if (!isDeepStrictEqual(
        now,
        shown,
      )) {
        shown = now
        since = Date.now()
      }
    }

    return shown
  }

  const firstTaken = async ({ calls }: { calls: DriverCall[] }): Promise<boolean> => {
    for (const call of calls) {
      const { isError } = await askViewer(call)

      if (!isError) {
        return true
      }
    }

    return false
  }

  // KEEP: The title comes from the window itself: in the list a page's title with a quote in it can end the row early and so name another profile.
  const profileOfWindow = async ({
    use,
    window,
    profiles,
  }: {
    use: Use
    window: number
    profiles: BrowserProfile[]
  }): Promise<BrowserProfile | undefined> => {
    const shown = await elementsOf({
      use,
      window,
      query: WINDOW_ROLE,
    })

    return profileInTitle({
      title: shown.find(({ role }) => role === WINDOW_ROLE)?.title ?? '',
      profiles,
    })
  }

  // KEEP: The menu brings the browser up for a moment, and a key typed then would land in it. So nothing happens while the owner uses keyboard or mouse. Nor when the profile may have a window that is only out of sight: the menu would bring back that one, which is the owner's.
  const openFromMenu = async ({
    use,
    pid,
    shown,
    profile,
    profiles,
  }: {
    use: Use
    pid: number
    shown: number[]
    profile: BrowserProfile
    profiles: BrowserProfile[]
  }): Promise<string | undefined> => {
    const open = (await windowsOf({ pid })).map(({ window_id: window }) => window)

    for (const window of open.filter(known => !shown.includes(known))) {
      const other = await profileOfWindow({
        use,
        window,
        profiles,
      })

      if (!other || other === profile) {
        return TOLD.profileClosed(profile)
      }
    }

    const bar = await elementsOf({
      use,
      window: shown[0],
      query: MENU_ROLE,
    })
    const menu = bar.find(({ title = '' }) => PROFILES_MENU.test(title))?.title

    if (menu === undefined) {
      return TOLD.profileClosed(profile)
    }

    if (!await ownerIsIdle()) {
      return TOLD.ownerIsBusy(profile)
    }

    const names = namesOnlyOf({
      profile,
      profiles,
    })
    const isOpening = await firstTaken({
      calls: shown.flatMap(window => names.map(name => ({
        name: 'invoke_menu',
        args: {
          pid,
          window_id: window,
          path: [
            menu,
            name,
          ],
        },
      }))),
    })

    return isOpening ? undefined : TOLD.profileClosed(profile)
  }

  // KEEP: Cmd+N reaches an app behind the others and leaves it there. It has to go to the window the app takes for its own, so each is tried.
  const openWindow = async ({
    use,
    named,
  }: {
    use: Use
    named?: string
  }): Promise<string | undefined> => {
    const { app } = use

    if (!app || !opensWindows({ app: app.name })) {
      return TOLD.opensNone
    }

    const { pid } = app
    const before = await shownWindows({ pid })

    if (!before.length) {
      return TOLD.hiddenApp
    }

    if (await hasKeyboard({ pid })) {
      return TOLD.ownerWorksHere
    }

    const profiles = profilesOf({ app: app.name })
    const profile = profileNamed({
      profiles,
      name: named,
    })

    if (!profile && (named !== undefined || profiles.length > 1)) {
      return TOLD.whichProfile({
        app: app.name,
        names: profiles.map(({ name }) => name),
      })
    }

    // KEEP: A new window comes up in the profile of the one that got the keys.
    const from: number[] = []

    for (const window of before) {
      const isInIt = profiles.length < 2 || profile === await profileOfWindow({
        use,
        window,
        profiles,
      })

      if (isInIt) {
        from.push(window)
      }
    }

    if (profile && !from.length) {
      const problem = await openFromMenu({
        use,
        pid,
        shown: before,
        profile,
        profiles,
      })

      if (problem) {
        return problem
      }
    }

    await firstTaken({
      calls: from.map(window => ({
        name: 'press_key',
        args: {
          target: {
            kind: 'window',
            pid,
            window_id: window,
          },
          key: 'n',
          modifiers: ['cmd'],
        },
      })),
    })
    const deadline = Date.now() + WINDOW_OPENS_MS
    let after = await shownWindows({ pid })

    while (after.every(window => before.includes(window)) && Date.now() < deadline) {
      after = await shownWindows({ pid })
    }

    const [
      window,
      ...others
    ] = after.filter(window => !before.includes(window))

    if (window === undefined) {
      return TOLD.didNotOpen
    }

    // KEEP: A window that hides another one opened as its tab, and a tab bar names every window in it.
    if (before.some(known => !after.includes(known))) {
      return TOLD.openedAsTab
    }

    if (others.length || await hasKeyboard({ pid })) {
      return TOLD.notSureWhose
    }

    keepAsLatestOwn({
      use,
      window,
    })
    use.window = window

    return undefined
  }

  // KEEP: An app that has only one window means that one. Where a task can open its own, the one that is open is somebody's.
  const windowToStartWith = async ({
    use,
    isFresh,
  }: {
    use: Use
    isFresh: boolean
  }): Promise<string | undefined> => {
    const { app } = use

    if (!app) {
      return undefined
    }

    const windows = await windowsOf(app)
    const known = [
      ...ownWindows.get(keyOf(use)) ?? [],
      windowGivenBack.get(keyOf(use)),
    ]
    const own = known.findLast(window => windows.some(({ window_id: open }) => open === window))

    if (own !== undefined || opensWindows({ app: app.name })) {
      use.window = own

      return own === undefined ? TOLD.noWindow : undefined
    }

    const shown = await shownWindows(app)
    use.window = shown.length === 1 ? shown[0] : undefined

    if (use.window !== undefined && isFresh) {
      keepAsLatestOwn({
        use,
        window: use.window,
      })
    }

    return use.window === undefined ? TOLD.noWindow : undefined
  }

  // KEEP: A running app is only selected. Asked to open again it would bring back the windows its owner hid.
  const howToLaunch = async ({ name }: { name: string }) => {
    const {
      app,
      close,
    } = appNamed({
      apps: await appsNow(),
      name,
    })

    if (!app) {
      return {
        problem: `No app is called ${JSON.stringify(name)}. ${close.length ? `These come close: ${close.join(', ')}.` : ''}`.trim(),
      }
    }

    const windows = app.running ? await windowsOf(app) : []

    if (windows.length) {
      return {
        args: { select: app.pid },
        isHidden: !windows.some(({ is_on_screen: isShown }) => isShown),
      }
    }

    return {
      args: { launch: app.launch_path ?? app.bundle_id ?? app.name },
      isFresh: true,
    }
  }

  const choosesApp = ({ args }: { args: Record<string, unknown> }) => args.select !== undefined
    || args.launch !== undefined

  const listAppNames = async ({
    titanId,
    task,
    app,
    window,
  }: Place & Partial<Pick<Use, 'app' | 'window'>>): Promise<ToolResult> => {
    const place = {
      titanId,
      task,
    }
    const { ownersWindow } = decisionFor(place)
    const result = await askViewer({
      name: 'apps',
      args: {},
    })
    const list = appsWithoutTitles({
      text: textOf({ result }),
      selected: app?.pid,
      isTheirs: ({ window: listed }) => listed !== ownersWindow
        && (listed === window || ownWindows.get(keyOf(place))?.has(listed) === true),
    })

    return answer({
      text: list ?? TOLD.unreadableApps,
      isError: !list || result.isError,
    })
  }

  const callApps = async ({
    use,
    args: asked,
  }: {
    use: Use
    args: Record<string, unknown>
  }): Promise<ToolResult> => {
    if (!choosesApp({ args: asked })) {
      show({
        use,
        phase: 'works',
        line: 'Looks at the open apps',
      })

      return await listAppNames(use)
    }

    show({
      use,
      phase: 'works',
      line: 'Opens an app',
    })
    const {
      args = asked,
      isFresh = false,
      isHidden = false,
      problem,
    } = typeof asked.launch === 'string' ? await howToLaunch({ name: asked.launch }) : {}

    if (problem ?? isHidden) {
      return answer({ text: problem ?? TOLD.hiddenApp })
    }

    const link = await linkOf({ use })
    const result = await link.tool({
      name: 'apps',
      args,
    })
    const text = textOf({ result })

    const [
      , name,
      pid,
    ] = (result.isError ? undefined : SELECTED.exec(text)) ?? []

    if (!name) {
      const isRunning = args.select === undefined
        || (await appsNow()).some(known => known.running && known.pid === args.select)

      return isRunning ? ofItsWindow({ result }) : answer({ text: TOLD.notRunning })
    }

    turns.free({ by: keyOf(use) })
    const app = {
      name,
      pid: Number(pid),
    }
    use.app = app
    void addIcon({
      use,
      app,
    })
    use.window = undefined
    forgetView({ use })
    show({
      use,
      line: `Opens ${name}`,
    })
    const missing = await windowToStartWith({
      use,
      isFresh,
    })

    return answer({
      text: `Selected ${name} (pid ${pid}). ${missing ?? 'Observe your window with computer({}).'}`,
      isError: false,
    })
  }

  const resize = async ({
    use,
    size,
  }: {
    use: Use
    size: unknown
  }): Promise<ToolResult> => {
    const wanted = readSize({ size })
    const own = isOpenedByAgent({ use }) && use.app
      ? (await windowsOf(use.app)).find(({ window_id: window }) => window === use.window)
      : undefined

    if (!own || !wanted) {
      return answer({ text: own ? TOLD.badSize : TOLD.sizeOfAnother })
    }

    if (isWithOwner({ use })) {
      return answer({ text: TOLD.ownerHasIt })
    }

    const waited = await takeWindow({ use })

    if (waited) {
      return waited
    }

    const [
      width,
      height,
    ] = wanted

    return ofItsWindow({
      result: await askViewer({
        name: 'set_window_frame',
        args: {
          pid: use.app?.pid,
          window_id: use.window,
          x: own.bounds.x,
          y: own.bounds.y,
          width,
          height,
        },
      }),
    })
  }

  const callWindow = async ({
    use,
    args: {
      titled,
      profile,
      size,
    },
  }: {
    use: Use
    args: Record<string, unknown>
  }): Promise<ToolResult> => {
    const { app } = use

    if (!app) {
      return answer({ text: TOLD.selectFirst })
    }

    show({
      use,
      phase: 'works',
      line: `Gets a window of ${app.name}`,
    })

    if (size !== undefined) {
      return await resize({
        use,
        size,
      })
    }

    if (typeof titled !== 'string') {
      const problem = await inTurn({
        key: app.pid,
        run: () => openWindow({
          use,
          named: typeof profile === 'string' ? profile : undefined,
        }),
      })

      if (problem === undefined) {
        forgetView({ use })
      }

      return answer({
        text: problem ?? `Window ${use.window} of ${app.name} is new and yours. Observe it with computer({}).`,
        isError: problem !== undefined,
      })
    }

    const found = windowsTitled({
      windows: await windowsOf(app),
      words: titled,
    })

    if (!found) {
      return answer({ text: TOLD.shortTitle })
    }

    const [
      named,
      ...others
    ] = found

    if (!named) {
      return answer({ text: TOLD.noTitle })
    }

    if (others.length) {
      return answer({ text: TOLD.manyTitles })
    }

    turns.free({ by: keyOf(use) })
    use.window = named.window_id
    forgetView({ use })

    return answer({
      text: `Window ${named.window_id} of ${app.name} it is. Observe it with computer({}).`,
      isError: false,
    })
  }

  // KEEP: What the owner took over is kept with its task, so it stays theirs over a restart.
  const takenOver = () => titans().filter(titanId => computerOn({ titanId }))
    .flatMap(titanId => Object.values(loadTitan({ titanId }).state.cards)
      .filter(card => card.computer?.ownersWindow !== undefined && !taskDone({ card }))
      .map(({
        id,
        title,
        computer,
      }) => ({
        titanId,
        task: id,
        title,
        window: computer?.ownersWindow,
      })))

  const isWithOwner = ({ use }: { use: Use }) => use.window !== undefined && [
    ...[...uses.values()].filter(({ phase }) => phase === 'owner'),
    ...takenOver(),
  ].some(other => keyOf(other) !== keyOf(use) && other.window === use.window)

  // KEEP: An address in the field does not mean that another page came: it may only be typed.
  const showsStartPage = ({ use }: { use: Use }): boolean => {
    const { startPage } = use
    const page = pageRowIn(use)
    const before = startPage?.page
    const isSamePage = page === undefined || (before !== undefined && page.label === before.label)
    const isStillThere = startPage !== undefined && startPage.window === use.window && isSamePage
    const namesNoPageYet = addressField(use) !== undefined && namesNoPage({
      app: use.app?.name,
      rows: use.rows,
    })

    return isStillThere || namesNoPageYet
  }

  const closedBecause = ({ use }: { use: Use }): string | undefined => {
    const entries = neverOpenEntries()
    const host = addressOf(use)

    if (isWithOwner({ use })) {
      return TOLD.ownerHasIt
    }

    if (host !== undefined && isClosedSite({
      host,
      entries,
    })) {
      return TOLD.closedSite
    }

    const shown = {
      app: use.app?.name,
      rows: use.rows,
    }

    if (holdsSites({ entries }) && hidesAddress(shown)) {
      return TOLD.hiddenAddress
    }

    return showsStartPage({ use }) ? TOLD.emptyAddress : undefined
  }

  // KEEP: A new tab has no address yet, and a page whose address was cleared looks the same. So the agent gets the address field, the buttons of the window and nothing else.
  const onlyItsAddress = ({
    use,
    text,
    isError,
  }: {
    use: Use
    text: string
    isError: boolean
  }): ToolResult => {
    const field = addressField(use)
    const lines = text.split('\n')
    const page = pageRowIn(use)

    const isPageSeen = page?.label !== undefined && page.label === use.seenPage

    if (use.window !== undefined && !isPageSeen) {
      use.startPage = {
        window: use.window,
        page,
      }
    }

    use.rows = [
      ...field ? [field] : [],
      ...use.rows.filter(row => !row.doubtful && isWindowButton(row)),
    ]
    use.whole = false
    use.closed = undefined

    return answer({
      text: [
        receiptOf({ text }),
        TOLD.emptyAddress,
        SHOWN_WINDOW.exec(text)?.[0],
        ...use.rows.map(({ row }) => lines.find(line => line.trimStart().startsWith(`- [${row}] `))),
      ].filter(Boolean).join('\n'),
      isError,
    })
  }

  const goesToClosedSite = ({ steps }: { steps: Step[] }) => steps.some(({ value = '' }) => {
    const host = hostOf({ text: value })

    return host !== undefined && isClosedSite({
      host,
      entries: neverOpenEntries(),
    })
  })

  const takeWindow = async ({ use }: { use: Use }): Promise<ToolResult | undefined> => {
    const { window } = use
    const by = keyOf(use)

    if (window === undefined) {
      return undefined
    }

    const holder = turns.holderOf({ window })

    if (holder === undefined || holder === by) {
      await turns.takeWithin({
        window,
        by,
        ms: 0,
      })

      return undefined
    }

    show({
      use,
      phase: 'waits',
    })
    const taken = await turns.takeWithin({
      window,
      by,
      ms: WAIT_FOR_WINDOW_MS,
      gone: () => !isLive({ use }),
    })
    show({
      use,
      phase: taken ? 'works' : 'waits',
    })
    use.closed = TOLD.stale

    return answer({ text: taken ? TOLD.yourTurn : TOLD.inUse })
  }

  const whoHas = ({ use }: { use: Use }) => {
    const holder = use.phase === 'waits' && use.window !== undefined
      ? uses.get(turns.holderOf({ window: use.window }) ?? '')
      : undefined

    return holder && holder !== use ? named(holder) : undefined
  }

  const whereItWent = async ({ use }: { use: Use }): Promise<string> => {
    const windows = use.app ? await windowsOf(use.app) : []
    const own = windows.find(({ window_id: window }) => window === use.window)

    if (!own) {
      return TOLD.windowGone
    }

    return own.is_on_screen ? UNSETTLED : TOLD.windowHidden
  }

  // KEEP: While a browser window closes it is still listed and shown for a moment, already without its address.
  const closesSoon = async ({ use }: { use: Use }): Promise<boolean> => {
    const deadline = Date.now() + WINDOW_CLOSES_MS

    while (await whereItWent({ use }) !== TOLD.windowGone) {
      if (Date.now() > deadline) {
        return false
      }

      await delay(WINDOW_POLL_MS)
    }

    return true
  }

  const inItsPage = async ({
    use,
    link,
    args: { query } = {},
    receipt = '',
  }: {
    use: Use
    link: DriverLink
    args?: Record<string, unknown>
    receipt?: string
  }): Promise<ToolResult | undefined> => {
    const page = await askForItsWindow({
      link,
      args: {
        window: use.window,
        ...query === undefined ? {} : { query },
      },
    })

    return page.isError || windowOf({ result: page }) !== use.window ? undefined : {
      ...page,
      content: [
        ...answer({ text: receipt }).content,
        ...page.content,
      ],
    }
  }

  // KEEP: The driver shows whatever window came up last. Whose it is nobody can tell, so the agent stays in its own and names another one by its title.
  const inItsWindow = async ({
    use,
    link,
    result,
    args,
  }: {
    use: Use
    link: DriverLink
    result: ToolResult
    args: Record<string, unknown>
  }): Promise<ToolResult> => {
    const text = textOf({ result })
    const window = windowOf({ result })

    // KEEP: The driver fails its look at a window that a step closed or minimized, though the step worked.
    if (result.isError && WINDOW_GONE.test(text)) {
      const told = await whereItWent({ use })

      return answer({
        text: told,
        isError: told === UNSETTLED || !ALL_SENT.test(text),
      })
    }

    if (window === undefined || window === use.window) {
      return result
    }

    const isTitled = use.app !== undefined && (await windowsOf(use.app))
      .some(({
        window_id: shown,
        title,
      }) => shown === window && title)
    const receipt = `${receiptOf({ text })}${isTitled ? TOLD.anotherCame : ''}`
    const page = await inItsPage({
      use,
      link,
      args,
      receipt,
    })

    if (page) {
      return {
        ...page,
        isError: result.isError,
      }
    }

    const told = await whereItWent({ use })

    if (told === UNSETTLED) {
      return answer({
        text: `${receipt}${told}`,
        isError: result.isError,
      })
    }

    // KEEP: With its own window gone or minimized the driver shows one that was there before, so nothing came up.
    const failedSteps = result.isError ? receiptOf({ text }) : ''

    return answer({
      text: `${failedSteps}${told}`,
      isError: result.isError,
    })
  }

  // KEEP: Goes on by itself only while everything left is typed into the address field, and not once the owner works in that app: then its keys go to them.
  const typeOn = async ({
    use,
    link,
    result,
    asked,
    steps,
    rows,
  }: {
    use: Use
    link: DriverLink
    result: ToolResult
    asked: AskedOfDriver
    steps: Step[]
    rows: Row[]
  }): Promise<ToolResult> => {
    const doneIn = ({
      result,
      from,
    }: {
      result: ToolResult
      from: number
    }) => stoppedInAddress({
      text: textOf({ result }),
      steps,
      rows,
      from,
    })
    let latest = result
    let done = doneIn({
      result,
      from: 0,
    })

    while (done !== undefined && use.app && !await hasKeyboard(use.app)) {
      const page = await inItsPage({
        use,
        link,
      })
      const view = page && viewOf({ result: page })

      if (view === undefined || !isLive({ use })) {
        return latest
      }

      latest = await askForItsWindow({
        link,
        args: {
          ...asked,
          view,
          actions: asked.actions?.slice(done),
        },
      })
      done = doneIn({
        result: latest,
        from: done,
      })
    }

    return latest
  }

  const showsAnAddress = ({ rows }: { rows: Row[] }) => Boolean(addressField({ rows })?.value)

  // KEEP: Edge adds what is typed to the address of the open page, and every browser adds it to a text the agent left. A call of its own empties the field in every browser tried.
  // The driver knows only the rows of its last look, so the field below a long page needs one of its own.
  const inFrontOfAddress = async ({
    use,
    link,
    asked,
    steps,
    rows,
  }: {
    use: Use
    link: DriverLink
    asked: AskedOfDriver
    steps: Step[]
    rows: Row[]
  }): Promise<AskedOfDriver> => {
    const lookAtIt = async () => {
      const result = await inItsPage({
        use,
        link,
        args: { query: ADDRESS_QUERY },
      })

      if (!result) {
        return undefined
      }

      const row = addressField({ rows: readRows({ text: textOf({ result }) }) })?.row

      return row === undefined ? undefined : {
        view: viewOf({ result }),
        row,
      }
    }

    let at: {
      view?: unknown
      row?: number
    } | undefined = use.addressBelowLongPage ? await lookAtIt() : {
      view: asked.view,
      row: addressField({ rows })?.row,
    }

    if (at && showsAnAddress({ rows })) {
      await askForItsWindow({
        link,
        args: {
          view: at.view,
          actions: [
            {
              set: {
                row: at.row,
                value: '',
              },
            },
          ],
        },
      })
      at = await lookAtIt()
    }

    if (!at) {
      return asked
    }

    const {
      view,
      row,
    } = at

    return {
      ...asked,
      view,
      actions: asked.actions?.map((
        action,
        index,
      ) => {
        const step = steps[index]

        if (!step?.target) {
          return action
        }

        const content = action[step.kind] as Record<string, unknown>

        return {
          [step.kind]: {
            ...content,
            row,
          },
        }
      }),
    }
  }

  // KEEP: Right after Enter a browser still shows the page before, or for a moment none.
  const onceItCame = async ({
    use,
    link,
    result,
    args,
  }: {
    use: Use
    link: DriverLink
    result: ToolResult
    args: Record<string, unknown>
  }): Promise<ToolResult> => {
    const deadline = Date.now() + PAGE_COMES_MS

    const isThere = ({ result }: { result: ToolResult }) => {
      const page = pageIn({ rows: readRows({ text: textOf({ result }) }) })

      return page !== undefined && page !== use.pageName
    }

    const receipt = receiptOf({ text: textOf({ result }) })
    let latest = result

    while (!isThere({ result: latest }) && isLive({ use }) && Date.now() < deadline) {
      await delay(PAGE_POLL_MS)
      const page = await inItsPage({
        use,
        link,
        args,
        receipt,
      })

      if (!page) {
        return latest
      }

      latest = page
    }

    return latest
  }

  const refuse = async ({
    use,
    refusal,
  }: {
    use: Use
    refusal: Refusal
  }): Promise<ToolResult> => {
    if (refusal.reason !== 'owner-words' || !refusal.label) {
      return refused({ refusal })
    }

    // KEEP: Nobody else changes the window while the owner decides.
    if (use.window !== undefined) {
      await turns.takeWithin({
        window: use.window,
        by: keyOf(use),
        ms: 0,
      })
    }

    show({
      use,
      phase: 'asks',
      // KEEP: An agent that tries again before it quotes asks nothing new, so the owner's answer still comes after the question.
      asks: use.asks?.label === refusal.label ? use.asks : {
        label: refusal.label,
        at: new Date().toISOString(),
      },
    })

    return refused({ refusal })
  }

  // KEEP: Seen on a Mac: while an app is in front, its keys go to its front window, whatever window an agent works in.
  const keysGoElsewhere = async ({ use }: { use: Use }): Promise<boolean> => {
    const text = textOf({
      result: await askViewer({
        name: 'apps',
        args: {},
      }),
    })
    const front = windowInFront({ text })

    return !front || front.pid === use.app?.pid && front.window !== use.window
  }

  // KEEP: The driver cuts a long text at its end, and in a terminal that is where the prompt is.
  const wholeTree = async ({ use }: { use: Use }): Promise<string | undefined> => {
    const { structuredContent } = await askViewer({
      name: 'get_window_state',
      args: {
        pid: use.app?.pid,
        window_id: use.window,
        include_screenshot: false,
        full_output: true,
      },
    })
    const tree = structuredContent?.tree_markdown

    return typeof tree === 'string' ? tree : undefined
  }

  const elementsOf = async ({
    use,
    window = use.window,
    query,
  }: {
    use: Use
    window?: number
    query?: string
  }): Promise<Element[]> => {
    const { structuredContent } = await askViewer({
      name: 'get_window_state',
      args: {
        pid: use.app?.pid,
        window_id: window,
        include_screenshot: false,
        tree_format: 'elements',
        ...query ? { query } : {},
      },
    })

    return (structuredContent?.elements ?? []) as Element[]
  }

  // KEEP: Each tab in the tab bar of macOS is a window of its own, and the bar names them all, also in the picture. The tabs of a browser belong to its one window.
  const sharesTabBar = async ({ use }: { use: Use }): Promise<boolean> => {
    const listsNoTab = use.whole && !use.rows.some(({ role }) => role === TAB_ROLE)

    if (!use.app || isBrowser({ app: use.app.name }) || listsNoTab) {
      return false
    }

    const buttons = await elementsOf({
      use,
      query: TAB_ROLE,
    })

    return buttons.filter(({ subrole }) => subrole === TAB_SUBROLE).length > 1
  }

  const rowsStillThere = async ({ use }: { use: Use }): Promise<Row[]> => {
    const added = use.rows.filter(row => use.rowsFromWindow.includes(row))
    const rows = confirmedByWindow({
      rows: use.rows.filter(row => !added.includes(row)),
      elements: await elementsOf({
        use,
        query: use.query,
      }),
    })

    return added.length ? [
      ...rows,
      ...confirmedByWindow({
        rows: added,
        elements: await elementsOf({
          use,
          query: `${ADDRESS_QUERY}|${BUTTON_ROLE}`,
        }),
      }),
    ] : rows
  }

  // KEEP: Safari lists its address after the page, so a long page cuts it off.
  const addressCutOff = async ({
    use,
    result,
  }: {
    use: Use
    result: ToolResult
  }): Promise<string | undefined> => {
    const text = textOf({ result })
    const isCutOff = text.includes(CUT_LIST) && hidesAddress({
      app: use.app?.name,
      rows: readRows({ text }),
    })

    if (!isCutOff) {
      return undefined
    }

    const elements = await elementsOf({
      use,
      window: windowOf({ result }),
      query: ADDRESS_QUERY,
    })

    return elements.map(rowTextAsDriverWritesIt)
      .find(text => addressField({ rows: readRows({ text }) }))
  }

  const namelessWindowButtonsFor = async ({
    use,
    query,
    result,
  }: {
    use: Use
    query: string
    result: ToolResult
  }): Promise<string[]> => {
    const names = windowButtonNames({ query })
    const window = windowOf({ result })

    if (!names.length || window === undefined) {
      return []
    }

    const buttons = await elementsOf({
      use,
      window,
      query: BUTTON_ROLE,
    })

    const shown = textOf({ result })
    const namedLike = ({ text }: { text: string }) => names.some(name => text.includes(`${BUTTON_ROLE} "${name}"`))

    return buttons.map(rowTextAsDriverWritesIt)
      .filter(text => namedLike({ text }) && !shown.includes(text))
  }

  // KEEP: The driver ends a long list before the window's own buttons, as on a start page full of favourites. Asked the same way as for the look, the window numbers them as in the list.
  const windowButtonsAfterListEnd = async ({
    use,
    query,
  }: {
    use: Use
    query?: string
  }): Promise<string[]> => {
    const elements = await elementsOf({
      use,
      query,
    })

    return elements.map(rowTextAsDriverWritesIt)
      .filter(line => readRows({ text: line }).some(isWindowButton))
  }

  // KEEP: An app stops drawing a window that others cover completely: Chrome then lists no page at all, and Safari draws nothing new. A few points behind the round corner of a window in front are enough.
  const broughtInSight = async ({
    use,
    window,
  }: {
    use: Use
    window: number
  }): Promise<Sight> => {
    if (!use.app) {
      return 'seen'
    }

    const look = async () => {
      const windows = await windowsOf({})
      const own = windows.find(({ window_id: known }) => known === window)

      return own && {
        isShown: own.is_on_screen,
        own: own.bounds,
        above: windows.filter(({
          is_on_screen: isShown,
          z_index: height,
        }) => isShown && (height ?? 0) > (own.z_index ?? 0)).map(({ bounds }) => bounds),
      }
    }

    const scene = await look()

    // KEEP: On another desktop, as while the owner is in a full-screen app, no place helps.
    if (scene && !scene.isShown) {
      return 'covered'
    }

    if (!scene?.above.length) {
      return 'seen'
    }

    const screens = await screensNow()

    if (!screens || isSeen({
      ...scene,
      screens,
    })) {
      return 'seen'
    }

    const agentOpenedIt = ownWindows.get(keyOf(use))?.has(window) === true

    if (!agentOpenedIt) {
      return 'covered'
    }

    const spot = spotBehindCorner({
      ...scene,
      screens,
    })

    if (!spot) {
      return 'covered'
    }

    await askViewer({
      name: 'set_window_frame',
      args: {
        pid: use.app.pid,
        window_id: window,
        ...spot,
      },
    })
    await delay(DRAWS_AGAIN_MS)
    const moved = await look()

    return moved !== undefined && isSeen({
      ...moved,
      screens,
    }) ? 'moved' : 'covered'
  }

  // KEEP: The driver refuses steps when the window moved since the look they belong to. So Othrys looks again itself, and they go on only while every control they name is still the same. A point in the picture names none, and what is there now nobody has seen, so it never goes on.
  const viewAfterMove = async ({
    use,
    link,
    steps,
  }: {
    use: Use
    link: DriverLink
    steps: Step[]
  }): Promise<number | undefined> => {
    const page = await inItsPage({
      use,
      link,
      args: { query: use.query },
    })
    const rows = await rowsStillThere({ use })
    const isSame = steps.every(({ target }) => {
      const row = rowOf({
        target,
        rows,
      })

      return target === undefined || row !== undefined && !row.doubtful
    })

    return page && isSame ? viewOf({ result: page }) : undefined
  }

  // KEEP: A browser's bookmarks bar is its owner's, like its start page. It can only be switched off for all windows at once, so its rows go and its place in the picture is painted over.
  const withoutBookmarks = async ({
    use,
    result,
    isPart,
  }: {
    use: Use
    result: ToolResult
    isPart: boolean
  }): Promise<ToolResult> => {
    const app = use.app?.name ?? ''
    const window = windowOf({ result }) ?? use.window
    const text = textOf({ result })
    const mayBeHidden = isPart || text.includes(CUT_LIST) || mayHoldBar({ text })

    if (window === undefined || !isBrowser({ app }) || !mayBeHidden) {
      return result
    }

    const bar = bookmarksBar({
      elements: await elementsOf({
        use,
        window,
        query: barQuery({ app }),
      }),
    })

    if (!bar) {
      return result
    }

    const content = await Promise.all(result.content.map(async part => {
      if (part.text !== undefined) {
        return {
          ...part,
          text: withoutBar({
            text: part.text,
            bar,
          }),
        }
      }

      const painted = part.data && bar.place ? await paintedOver({
        picture: part.data,
        type: part.mimeType ?? 'image/jpeg',
        place: bar.place,
      }) : undefined

      return painted ? {
        ...part,
        data: painted,
      } : {
        type: 'text',
        text: TOLD.unpainted,
      }
    }))

    return {
      ...result,
      content,
    }
  }

  const callComputer = async ({
    use,
    args,
  }: {
    use: Use
    args: Record<string, unknown>
  }): Promise<ToolResult> => {
    const steps = readSteps({ actions: args.actions })

    if (!steps) {
      return answer({ text: TOLD.unreadable })
    }

    const asksFor = typeof args.window === 'number' ? args.window : use.window

    if (use.app && args.stop !== true) {
      if (asksFor === undefined) {
        return answer({ text: TOLD.noWindow })
      }

      if (!isTheirs({ use })({ window: asksFor })) {
        return answer({ text: TOLD.notYours })
      }

      if (steps.length && asksFor !== use.window) {
        return answer({ text: TOLD.lookFirst })
      }
    }

    const isShut = isWithOwner({ use }) ? TOLD.ownerHasIt : use.closed

    if (steps.length && isShut) {
      return answer({ text: isShut })
    }

    if (goesToClosedSite({ steps })) {
      return answer({ text: TOLD.closedSite })
    }

    const query = typeof args.query === 'string' ? withAddress({ query: args.query }) : undefined

    if (query && query.length > LONGEST_QUERY) {
      return answer({ text: TOLD.longQuery })
    }

    const isPart = !use.whole && use.window !== undefined && steps.some(namesControl)
    const rows = isPart ? await rowsStillThere({ use }) : use.rows
    const isOthrys = showsOthrys({
      app: use.app?.name,
      rows,
      addresses: ownAddresses,
    })
    const {
      refusal,
      said,
    } = checkSteps({
      steps,
      rows,
      app: use.app?.name,
      allowed: use.allowed,
      yes: yeses.get(keyOf(use)),
      whole: use.whole,
      terminal: use.wholeTerminal,
      isOthrys,
      isOwnWindow: isOpenedByAgent({ use }),
    })

    if (refusal) {
      return await refuse({
        use,
        refusal,
      })
    }

    if (steps.length) {
      const waited = await takeWindow({ use })

      if (waited) {
        return waited
      }
    }

    const lineOf = ({ step }: { step?: Step }) => step
      ? stepWords({
        step,
        rows,
        said,
      })
      : `Looks at ${use.app?.name ?? 'the window'}`
    use.allowed = use.allowed.filter(press => !said.includes(press))
    show({
      use,
      phase: 'works',
      line: lineOf({ step: steps[0] }),
      asks: said.some(({ label }) => label === use.asks?.label) ? undefined : use.asks,
    })
    const link = await linkOf({ use })

    const sight = asksFor === undefined || args.stop === true ? 'seen' : await broughtInSight({
      use,
      window: asksFor,
    })
    use.isCovered = sight === 'covered'
    const view = steps.length && sight === 'moved' ? await viewAfterMove({
      use,
      link,
      steps,
    }) : undefined

    const actions = Array.isArray(args.actions) ? {
      actions: withScheme({
        actions: byRow({
          actions: args.actions,
          steps,
          rows,
        }),
        steps,
        rows,
      }) as AskedOfDriver['actions'],
    } : {}
    // KEEP: Unasked the driver shows the app's front window, which may be anybody's.
    const isLook = !steps.length && args.stop !== true && asksFor !== undefined
    const lookedAt = isLook ? { window: asksFor } : {}
    const asked: AskedOfDriver = {
      ...args,
      ...WITHOUT_EARLIER_PICTURES,
      ...lookedAt,
      ...query ? { query } : {},
      ...view === undefined ? {} : { view },
      ...actions,
    }
    const sendOnce = ({ asked }: { asked: AskedOfDriver }) => askForItsWindow({
      link,
      args: asked,
      stepped: ({ done }) => {
        const step = steps[done]

        if (step && isLive({ use })) {
          show({
            use,
            line: lineOf({ step }),
          })
        }
      },
    })

    const send = async () => {
      const needsOwnLook = use.addressBelowLongPage !== undefined || showsAnAddress({ rows })
      const typesAddress = needsOwnLook && typesOnlyAddress({
        steps,
        rows,
      })
      const sent = typesAddress ? await inFrontOfAddress({
        use,
        link,
        asked,
        steps,
        rows,
      }) : asked

      return await typeOn({
        use,
        link,
        result: await sendOnce({ asked: sent }),
        asked: sent,
        steps,
        rows,
      })
    }

    const sendInTurn = async (): Promise<ToolResult | undefined> => {
      if (steps.some(usesCaret) && await keysGoElsewhere({ use })) {
        return undefined
      }

      // KEEP: The owner may have taken the window over while this call waited for its turn.
      if (use.window !== undefined && turns.holderOf({ window: use.window }) !== keyOf(use)) {
        throw new LinkClosed()
      }

      if (!isOthrys) {
        return await send()
      }

      const typing: (typeof typedInOthrys)[number] = { from: new Date().toISOString() }
      typedInOthrys.push(typing)

      try {
        return await send()
      } finally {
        typing.to = new Date(Date.now() + PAGE_HEARS_MS).toISOString()
      }
    }

    const { app } = use
    const shown = steps.length && app ? await inTurn({
      key: app.pid,
      run: sendInTurn,
    }) : await send()

    if (!shown) {
      return answer({ text: TOLD.otherWindow })
    }

    use.window = asksFor
    const shownAfter = await inItsWindow({
      use,
      link,
      result: shown,
      args: asked,
    })
    const typed = {
      steps,
      rows,
    }
    const entersAddress = !shownAfter.isError && opensAddress(typed)
    const seen = entersAddress ? await onceItCame({
      use,
      link,
      result: shownAfter,
      args: asked,
    }) : shownAfter
    const address = await addressCutOff({
      use,
      result: seen,
    }) ?? ''
    const named = {
      ...seen,
      content: seen.content.map(part => part.text === undefined ? part : {
        ...part,
        text: withWindowButtons({ text: part.text }),
      }),
    }
    const namedText = textOf({ result: named })
    const mayBeClosing = steps.length > 0
      && !namedText.endsWith(TOLD.windowGone)
      && hidesAddress({
        app: use.app?.name,
        rows: readRows({ text: `${namedText}\n${address}` }),
      })
    const isClosed = mayBeClosing && await closesSoon({ use })
    const result = isClosed ? answer({
      text: TOLD.windowGone,
      isError: seen.isError === true,
    }) : await withoutBookmarks({
      use,
      result: named,
      isPart: query !== undefined || args.image_only === true,
    })

    const windowButtons = typeof args.query === 'string' ? await namelessWindowButtonsFor({
      use,
      query: args.query,
      result,
    }) : []

    // KEEP: Its turn ended, or the owner's word came, while the driver worked: nobody checked this view.
    if (!isLive({ use })) {
      throw new LinkClosed()
    }

    const text = textOf({ result })

    if (text.endsWith(TOLD.windowGone)) {
      ownWindows.get(keyOf(use))?.delete(use.window ?? 0)
      turns.free({ by: keyOf(use) })
      use.window = undefined
      use.rows = []
      use.wholeTerminal = undefined

      return result
    }

    use.window = windowOf({ result }) ?? use.window

    windowGivenBack.delete(keyOf(use))

    if (isOpenedByAgent({ use }) && use.window !== undefined) {
      keepAsLatestOwn({
        use,
        window: use.window,
      })
    }

    const rowsAdded = [
      ...address ? [address] : [],
      ...windowButtons,
    ]
    use.rowsFromWindow = readRows({ text: rowsAdded.join('\n') })
    use.addressBelowLongPage = address ? use.rowsFromWindow[0] : undefined
    use.rows = [
      ...readRows({ text }),
      ...use.rowsFromWindow,
    ]
    use.wholeTerminal = undefined
    use.pageName = query ? use.pageName : pageIn(use)

    use.query = query
    use.whole = !query && args.image_only !== true && !text.includes(CUT_LIST)
    use.closed = args.stop === true || !use.app
      ? undefined
      : closedBecause({ use })

    if (!use.closed && args.stop !== true && await sharesTabBar({ use })) {
      use.closed = TOLD.sharesTabBar
    }

    if (args.stop === true) {
      turns.free({ by: keyOf(use) })
      use.app = undefined
      use.window = undefined
    }

    if (use.closed === TOLD.emptyAddress) {
      const isListed = use.rows.some(row => !row.doubtful && isWindowButton(row))
      const unlisted = isListed ? [] : await windowButtonsAfterListEnd({
        use,
        query,
      })

      if (!isLive({ use })) {
        throw new LinkClosed()
      }

      use.rows.push(...readRows({ text: unlisted.join('\n') }))

      return onlyItsAddress({
        use,
        text: [
          text,
          address,
          ...windowButtons,
          ...unlisted,
        ].join('\n'),
        isError: result.isError === true,
      })
    }

    if (use.closed) {
      const isWindowNews = use.rows.length === 0
        && (text.includes('Observe again before continuing') || text.endsWith(TOLD.windowHidden))
      use.rows = []

      return isWindowNews ? answer({
        text,
        isError: result.isError === true,
      }) : answer({ text: use.closed })
    }

    const isPictureBehindList = use.startPage !== undefined && use.startPage.window === use.window
    use.startPage = undefined
    use.seenPage = query ? use.seenPage : pageIn(use)
    const listed = query ? undefined : readTerminal({ text })
    const tree = listed && !use.whole ? await wholeTree({ use }) : undefined

    if (!isLive({ use })) {
      throw new LinkClosed()
    }

    if (tree !== undefined) {
      use.wholeTerminal = readTerminal({ text: tree })
    } else if (use.whole) {
      use.wholeTerminal = listed
    }

    const added = [...rowsAdded]

    if (isPictureBehindList) {
      added.push(TOLD.pictureNext)
    }

    if (tree !== undefined && use.wholeTerminal?.value) {
      added.push(TOLD.terminalEnd({ text: use.wholeTerminal.value.slice(-SHOWN_OF_TERMINAL) }))
    }

    if (use.wholeTerminal) {
      added.push(TOLD.terminal)
    }

    return {
      ...result,
      content: [
        ...result.content.filter(({ text }) => text !== undefined || !isPictureBehindList),
        ...added.map(text => ({
          type: 'text',
          text,
        })),
      ],
    }
  }

  const ownerSaidIt = async ({
    use,
    args: {
      press,
      quote,
      all,
    },
  }: {
    use: Use
    args: Record<string, unknown>
  }): Promise<ToolResult> => {
    if (typeof press !== 'string' || typeof quote !== 'string') {
      return answer({ text: TOLD.noQuote })
    }

    const wide = all === true
    const message = ownerSaid({
      titanId: use.titanId,
      task: use.task,
      press,
      quote,
      wide,
      asked: use.asks?.label === press ? use.asks.at : undefined,
      from: decisionFor(use).wordsFrom,
      typedByAgent: ({
        at,
        actor,
      }) => actor === PAGE_ACTOR && typedInOthrys.some(({
        from,
        to,
      }) => at >= from && (to === undefined || at <= to)),
    })

    if (!message) {
      return answer({ text: wide ? TOLD.oneOnly : TOLD.noQuote })
    }

    // KEEP: The whole message tells how far a yes goes, so a quote cannot leave its end out.
    const reach = reachOf(message)

    if (wide && typeof reach === 'string') {
      return answer({ text: TOLD.unclear })
    }

    const covered = wide && typeof reach !== 'string' ? reach : undefined

    if (covered) {
      yeses.set(
        keyOf(use),
        {
          ...covered,
          quote,
        },
      )
    } else {
      use.allowed = [
        ...use.allowed.filter(({ label }) => label !== press),
        {
          label: press,
          quote,
        },
      ]
    }

    const covers = [
      'every press',
      covered?.only.length && `for ${covered.only.join(' and ')}`,
      covered?.until.length && `up to ${covered.until.join(' and ')}`,
    ].filter(Boolean).join(' ')
    await keepDecision({
      titanId: use.titanId,
      task: use.task,
      text: `You said ${quoted({ label: quote })}: allowed ${wide ? covers : `${quoted({ label: press })} once`}`,
      noteId: wide ? undefined : pressId({
        task: use.task,
        message: message.id,
        press,
      }),
      meta: {
        at: new Date().toISOString(),
        actor: OTHRYS_ACTOR,
      },
    })
    show({
      use,
      phase: 'works',
    })

    return answer({
      text: wide ? TOLD.allowedAll : TOLD.allowed,
      isError: false,
    })
  }

  const allowedByMac = async () => {
    await start()
    const permissions = await readPermissions()

    return permissions?.accessibility && permissions.screenRecording
  }

  const callInSight = async ({
    use,
    args,
  }: {
    use: Use
    args: Record<string, unknown>
  }): Promise<ToolResult> => {
    use.isCovered = false
    const result = await callComputer({
      use,
      args: withoutClickOnAddress({
        args,
        rows: use.rows,
      }),
    })

    return use.isCovered && !textOf({ result }).includes(TOLD.windowHidden) ? {
      ...result,
      content: [
        ...result.content,
        {
          type: 'text',
          text: TOLD.covered,
        },
      ],
    } : result
  }

  const TOOLS: Record<string, ({
    use,
    args,
  }: {
    use: Use
    args: Record<string, unknown>
  }) => Promise<ToolResult> | ToolResult> = {
    apps: callApps,
    window: callWindow,
    computer: callInSight,
    owner_said: ownerSaidIt,
  }

  const viewerLink = () => {
    viewer ??= start().then(() => connectDriver({
      ended: () => {
        viewer = undefined
        restDriver()
      },
    }))
      .catch(error => {
        viewer = undefined

        throw error
      })

    return viewer
  }

  // KEEP: The connection rests after its last call has ended. A long text of the owner takes longer than any pause between two pictures.
  const askViewer = async ({ ...call }: DriverCall): Promise<ToolResult> => {
    clearTimeout(viewerRest)
    viewing++

    try {
      const { tool } = await viewerLink()

      return await tool(call)
    } finally {
      viewing--

      if (!viewing) {
        clearTimeout(viewerRest)
        viewerRest = setTimeout(
          () => void viewer?.then(
            ({ close }) => close(),
            () => undefined,
          ),
          VIEWER_REST_MS,
        ).unref()
      }
    }
  }

  const readPicture = async ({
    use,
    pid,
    window,
  }: {
    use: Use
    pid: number
    window: number
  }): Promise<ComputerPicture> => {
    const forLookingOnly = use.phase !== 'owner'
    const result = await askViewer({
      name: 'get_window_state',
      args: {
        pid,
        window_id: window,
        display_only: forLookingOnly,
        include_accessibility_tree: false,
        screenshot_format: 'jpeg',
        max_image_dimension: PICTURE_SIDE,
      },
    })
    const data = result.content.find(({ type }) => type === 'image')?.data

    if (data) {
      const {
        screenshot_width: width,
        screenshot_height: height,
      } = result.structuredContent ?? {}

      if (!forLookingOnly && typeof width === 'number' && typeof height === 'number') {
        use.seen = {
          width,
          height,
        }
      }

      return {
        picture: Buffer.from(
          data,
          'base64',
        ),
      }
    }

    return { missing: textOf({ result }).includes('screen_locked') ? 'locked' : 'none' }
  }

  const failed = ({
    titanId,
    task,
    name,
    error,
    started,
    lost = TOLD.lost,
  }: Place & {
    name: string
    error: unknown
    started: number
    lost?: string
  }): ToolResult => {
    if (error instanceof LinkClosed) {
      return answer({ text: lost })
    }

    if (error instanceof DriverRefused) {
      return answer({ text: `The driver did not take this call: ${error.message}` })
    }

    log({
      operation: 'computer.call',
      level: 'error',
      name,
      titanId,
      taskId: task,
      error,
      ms: performance.now() - started,
    })

    return answer({ text: TOLD.broken })
  }

  const handle = async ({
    titanId,
    task,
    name,
    args,
    signal,
  }: Place & {
    name: string
    args: Record<string, unknown>
    signal: AbortSignal
  }): Promise<ToolResult> => {
    const tool = Object.hasOwn(
      TOOLS,
      name,
    ) ? TOOLS[name] : undefined
    const place = {
      titanId,
      task,
    }

    if (!tool) {
      return answer({ text: `Unknown tool ${name}` })
    }

    if (closed) {
      return answer({ text: TOLD.restarting })
    }

    if (signal.aborted) {
      return answer({ text: TOLD.lost })
    }

    const decided = decisionFor(place)

    if (decided.stopped) {
      return answer({ text: TOLD.stopped })
    }

    const started = performance.now()

    if (decided.ownersWindow !== undefined) {
      if (name !== 'apps' || choosesApp({ args })) {
        return answer({ text: TOLD.ownerHasIt })
      }

      try {
        return await listAppNames(place)
      } catch (error) {
        return failed({
          ...place,
          name,
          error,
          started,
        })
      }
    }

    const use = useOf(place)
    const held = heldBecause(use)

    if (held) {
      return answer({ text: held })
    }

    clearTimeout(use.rest)

    try {
      if (!use.link && !await allowedByMac()) {
        if (isLive({ use })) {
          letGo({ use })
        }

        return answer({ text: heldBecause(use) ?? TOLD.notAllowed })
      }

      if (!isLive({ use })) {
        throw new LinkClosed()
      }

      const result = await tool({
        use,
        args,
      })
      log({
        operation: 'computer.call',
        name,
        titanId,
        taskId: task,
        status: result.isError ? 'refused' : 'done',
        ms: performance.now() - started,
      })

      // KEEP: Fields beside the content, such as structuredContent, may hold windows too, and some agents show them.
      return {
        content: result.content,
        isError: result.isError,
      }
    } catch (error) {
      return failed({
        ...place,
        name,
        error,
        started,
        lost: heldBecause(use),
      })
    } finally {
      restUse({ use })
    }
  }

  return {
    async permissions() {
      await start()
      restDriver()

      return await readPermissions()
    },
    askOwner: () => startNext({ askOwner: true }),
    startAgain: () => startNext({ afresh: true }),
    // KEEP: One call at a time for a task: its rows, its app and its yes belong to one view.
    call: ({
      titanId,
      task,
      name,
      args,
      signal,
    }: Place & {
      name: string
      args: Record<string, unknown>
      signal: AbortSignal
    }): Promise<ToolResult> => inCalls({
      key: keyOf({
        titanId,
        task,
      }),
      run: () => handle({
        titanId,
        task,
        name,
        args,
        signal,
      }),
    }),
    async stop({
      titanId,
      task,
      meta,
    }: Place & { meta: Meta }): Promise<boolean> {
      const place = {
        titanId,
        task,
      }

      if (isOver(place)) {
        return false
      }

      const isTheirs = decisionFor(place).ownersWindow !== undefined
        || uses.get(keyOf(place))?.phase === 'owner'
      yeses.delete(keyOf(place))

      if (!isTheirs) {
        const use = useOf(place)
        use.phase = 'stopped'
        use.line = undefined
        use.asks = undefined
        closeLink({ use })
      }

      changed()
      await keepDecision({
        ...place,
        text: 'Stopped, until you let it go on',
        computer: {
          ...decisionFor(place),
          stopped: true,
          wordsFrom: meta.at,
        },
        meta,
      })

      return true
    },
    async goOn({
      titanId,
      task,
      meta,
    }: Place & { meta: Meta }): Promise<boolean> {
      const place = {
        titanId,
        task,
      }

      const {
        stopped,
        ...decided
      } = decisionFor(place)

      if (!stopped) {
        return false
      }

      await keepDecision({
        ...place,
        text: 'You let it use the computer again',
        computer: {
          ...decided,
          wordsFrom: meta.at,
        },
        meta,
      })

      if (decided.ownersWindow === undefined) {
        uses.delete(keyOf(place))
      }

      changed()

      return true
    },
    // KEEP: The agent's side of a call ended before its answer, as when its turn is stopped.
    hangUp({ ...place }: Place): void {
      const use = uses.get(keyOf(place))

      if (use && isLive({ use })) {
        letGo({ use })
      }
    },
    async takeOver({
      titanId,
      task,
      meta,
    }: Place & { meta: Meta }): Promise<boolean> {
      const place = {
        titanId,
        task,
      }
      const use = uses.get(keyOf(place))

      if (!use?.app || use.window === undefined || use.phase === 'waits' || isWithOwner({ use })) {
        return false
      }

      // KEEP: A task that only looked has no turn, and another one may be at work in this window right now.
      const holder = uses.get(turns.holderOf({ window: use.window }) ?? '')

      if (holder && holder !== use) {
        holder.line = undefined
        closeLink({ use: holder })
      }

      turns.take({
        window: use.window,
        by: keyOf(use),
      })
      clearTimeout(use.rest)
      use.phase = 'owner'
      use.line = undefined
      use.asks = undefined
      hangUpOn({ use })
      changed()
      // KEEP: With the task, since an agent goes on by itself after a restart and what the owner typed may still be in the window.
      await keepDecision({
        ...place,
        text: 'You took the window over',
        computer: {
          ...decisionFor(place),
          ownersWindow: use.window,
        },
        meta,
      })

      return true
    },
    async showWindow({
      titanId,
      task,
    }: Place): Promise<boolean> {
      const use = uses.get(keyOf({
        titanId,
        task,
      }))

      if (!use?.app || use.phase !== 'owner') {
        return false
      }

      const { isError } = await askViewer({
        name: 'bring_to_front',
        args: {
          pid: use.app.pid,
          window_id: use.window,
        },
      })

      return !isError
    },
    // KEEP: What the owner presses and types in the picture. It passes no rules, since it is theirs, and is written down nowhere.
    async ownerDoes({
      titanId,
      task,
      input,
    }: Place & { input: OwnerInput }): Promise<{ refused?: string } | undefined> {
      const use = uses.get(keyOf({
        titanId,
        task,
      }))

      if (!use?.app || use.window === undefined || use.phase !== 'owner') {
        return undefined
      }

      const {
        app: { pid },
        window,
      } = use
      const isTheirs = () => uses.get(keyOf(use)) === use && use.phase === 'owner'
      const isTyped = 'text' in input || 'key' in input

      const send = async () => {
        const strays = isTyped && await keysGoElsewhere({ use })

        if (!use.seen) {
          await readPicture({
            use,
            pid,
            window,
          })
        }

        // KEEP: They may have given the window back while this waited.
        if (!isTheirs()) {
          return undefined
        }

        if (strays) {
          return { refused: OTHER_WINDOW_IN_FRONT }
        }

        if (!use.seen) {
          return { refused: 'The window cannot be seen now' }
        }

        const {
          name,
          args,
        } = callFor({
          input,
          ...use.seen,
        })
        const result = await askViewer({
          name,
          args: {
            target: {
              kind: 'window',
              pid,
              window_id: window,
            },
            ...args,
          },
        })

        return { refused: result.isError ? textOf({ result }) : undefined }
      }

      try {
        return await inTurn({
          key: pid,
          run: send,
        })
      } catch (error) {
        if (error instanceof LinkClosed) {
          return { refused: 'The connection to the window ended. Try again' }
        }

        if (error instanceof DriverRefused) {
          return { refused: error.message }
        }

        throw error
      }
    },
    async giveBack({
      titanId,
      task,
      meta,
    }: Place & { meta: Meta }): Promise<boolean> {
      const place = {
        titanId,
        task,
      }
      const {
        ownersWindow,
        ...decided
      } = decisionFor(place)

      if (ownersWindow === undefined) {
        return false
      }

      await keepDecision({
        ...place,
        text: 'You gave the window back',
        computer: decided,
        meta,
      })
      windowGivenBack.set(
        keyOf(place),
        ownersWindow,
      )
      const use = uses.get(keyOf(place))

      if (use) {
        letGo({ use })
      } else {
        changed()
      }

      return true
    },
    // KEEP: A finished turn gives its window back, unless a button still waits for the owner's yes. Their answer has one turn to use it.
    turnEnded({ ...place }: Place): void {
      const use = uses.get(keyOf(place))

      if (!use || !isLive({ use }) || use.phase === 'rests') {
        return
      }

      const { asks } = use

      if (!asks || asks.answered) {
        letGo({ use })

        return
      }

      asks.answered = true
      show({
        use,
        phase: 'asks',
        line: undefined,
      })
      restUse({ use })
    },
    uses(): ComputerUse[] {
      for (const use of uses.values()) {
        const waitsForOwner = use.phase === 'stopped' || use.phase === 'rests' || use.phase === 'asks'

        if (waitsForOwner && isOver(use)) {
          closeLink({ use })
          yeses.delete(keyOf(use))
          ownWindows.delete(keyOf(use))
          windowGivenBack.delete(keyOf(use))
          uses.delete(keyOf(use))
        }
      }

      const shown = [...uses.values()].map(use => ({
        ...named(use),
        app: use.app?.name,
        icon: use.app?.icon,
        phase: use.phase,
        line: use.line,
        asks: use.asks?.label,
        waitsFor: whoHas({ use }),
        yes: yeses.get(keyOf(use)),
      }))
      // KEEP: From before a restart: a stop is on the task, and nothing of it is in memory.
      const stoppedBefore = titans().flatMap(titanId => {
        const cards = Object.values(loadTitan({ titanId }).state.cards)

        return cards.filter(card => card.computer?.stopped && !taskDone({ card })).map(({
          id,
          title,
        }) => ({
          titanId,
          task: id,
          title,
          phase: 'stopped' as const,
        }))
      })
      const ownersBefore = takenOver().map(({
        titanId,
        task,
        title,
      }) => ({
        titanId,
        task,
        title,
        phase: 'owner' as const,
      }))
      // KEEP: A stopped task may still have a window that is the owner's, and shows as theirs until they give it back.
      const before = [
        ...new Map([
          ...stoppedBefore,
          ...ownersBefore,
        ].map(use => [
          keyOf(use),
          use,
        ])).values(),
      ].filter(use => !uses.has(keyOf(use)))

      return [
        ...shown,
        ...before,
      ]
    },
    async takeYesBack({
      titanId,
      task,
      meta,
    }: Place & { meta: Meta }): Promise<boolean> {
      const place = {
        titanId,
        task,
      }
      const had = yeses.delete(keyOf(place))
      const use = uses.get(keyOf(place))

      if (use?.phase === 'rests') {
        uses.delete(keyOf(use))
      }

      changed()

      if (had) {
        await keepDecision({
          ...place,
          text: 'You took your yes back',
          computer: {
            ...decisionFor(place),
            wordsFrom: meta.at,
          },
          meta,
        })
      }

      return had
    },
    // KEEP: The newest picture of the window, taken when somebody looks and kept nowhere. A waiting task shows the window it waits for.
    async picture({
      titanId,
      task,
    }: Place): Promise<ComputerPicture> {
      const use = uses.get(keyOf({
        titanId,
        task,
      }))

      if (!use?.app || use.window === undefined || use.phase === 'stopped') {
        return { missing: 'none' }
      }

      return await readPicture({
        use,
        pid: use.app.pid,
        window: use.window,
      })
    },
    // KEEP: A changed list needs a driver started with it, so every agent selects its app again; a Titan switched off loses the computer at once.
    settingsChanged({
      before,
      after,
    }: {
      before: SettingsDocument
      after: SettingsDocument
    }): void {
      const newList = !isDeepStrictEqual(
        before.global.neverOpen,
        after.global.neverOpen,
      )

      for (const use of uses.values()) {
        const switchedOff = after.titans[use.titanId]?.computer !== true

        if (switchedOff) {
          yeses.delete(keyOf(use))
        }

        if (switchedOff && use.phase !== 'stopped' || newList && isLive({ use })) {
          letGo({ use })
        }
      }
    },
    async close(): Promise<void> {
      closed = true
      clearTimeout(viewerRest)

      for (const use of uses.values()) {
        closeLink({ use })
      }

      clearTimeout(driverRest)
      await viewer?.then(
        ({ close }) => close(),
        () => undefined,
      )

      if (driverInstalled()) {
        await stopDriver()
      }
    },
  }
}
