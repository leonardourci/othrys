#!/usr/bin/env node
// KEEP: Stands in for Cua Driver and answers with what the real one said, kept in recorded.json.
// In $COMPUTER_FIXTURE it notes each start in starts.jsonl and each step that reached a window in steps.jsonl.
// While the file hold exists there, a step waits. A long text goes letter by letter into typed, as on a real Mac.
// Rows below a line that begins with “Partial accessibility context” were cut off the list: only the window's elements have them.
// Rows below one that begins with “⚠️ PARTIAL TREE” the driver did not even read: only a look with a query finds and presses them.
// elements gives the window's elements themselves, for names that a line cannot tell apart from the rest of its row.
// windows holds the app's windows, the front one last, and window-<id> what one other than 31 shows. opens makes the next step open a window with that title, closes makes it close its own, quits ends the app with it and hides minimizes it. fades closes it slowly: a few reads of the list still have it, and it shows no more than its title.
// returns names a window that macOS brings back a few reads of the list later.
// While a new window opens by Cmd+N, alongside names another that comes with it, tabbed makes it a tab that hides the ones before, and visited lets the owner switch to the app, which entered notes.
// refuses is why the next step reaches nobody, interrupted makes the next look a picture without a view, and aside holds other fields of an answer.
// unsettled is what the next look answers while windows open or close.
// launched.jsonl notes each app that was opened by name, which brings its hidden windows back.
// swaps names a field that a click swaps for another one, as Safari does with its address field, so nothing after the click in that call reaches it.
// profiles names the browser profile of each window by its id. A window opened by Cmd+N gets the one of the window that took the keys, and one from the menu bar the one chosen there.
// menu holds the title of a menu and then its entries: choosing one opens a window in that profile.
// scrambled is a list of apps that nobody can read.
// tree is what the window holds without any text cut short.
// app changes the name of the app, address the address its window shows, window the whole list of its controls, and permissions.json what the Mac allows.
// sister puts another window of the same app in front of all others, until front names the one that was brought up.
// suggests names a field that opens a list of suggestions, for which the driver stops, and visits lets the owner open a window at that moment.
// shifts is what the window lists once a field was set.
// arrives is what the window lists a few looks after Enter, as a page that loads.
// popup makes it show the browser's list of suggestions, a window of its own, unless a window is asked for.
// While slow exists there, it waits before it says what the Mac allows. In asked it notes that question.
// While opening exists there, a driver that shows its window for the two switches is not up yet.
// unguarded makes it run without its policy, which refuses every connection as the real one does; garble makes it answer half a line.
// Like the real one it takes a view once, filters by query (keeping the rows that a found one belongs to), and presses a control when a word of its label starts with the name.
import { appendFileSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, connect } from 'node:net'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { setTimeout as delay } from 'node:timers/promises'

const POLL_MS = 5
const LOOKS_BEFORE = 2
const READS_BEFORE = 3
const NOT_READ = '⚠️ PARTIAL TREE'
const WINDOW_BUTTONS = [
  ' - [3] AXButton',
  ' - [4] AXButton [help="this button also has an action to zoom the window" actions=[press,zoomwindow]]',
  ' - [5] AXButton',
]
const LONG_TEXT = 100
const SHORTCUTS = [
  'find',
  'select_all',
  'save',
  'undo',
]
const JPEG = '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAFA3PEY8MlBGQUZaVVBfeMiCeG5uePWvuZHI////////////////////////////////////////////////////wAALCAAiADIBAREA/8QAFQABAQAAAAAAAAAAAAAAAAAAAAT/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/9oACAEBAAA/ALQAAAAAAAAAAB//2Q=='
const recorded = JSON.parse(readFileSync(
  new URL(
    'recorded.json',
    import.meta.url,
  ),
  'utf8',
))
const at = ({ name }) => join(
  process.env.COMPUTER_FIXTURE,
  name,
)

const foundWithTheirParents = ({
  lines,
  terms,
}) => {
  const kept = new Set()

  for (const [
    found,
    line,
  ] of lines.entries()) {
    if (terms.some(term => line.toLowerCase().includes(term))) {
      kept.add(found)
      let depth = Infinity

      for (let above = found; depth && above >= 0; above -= 1) {
        const [
          , indent,
        ] = /^(\s*)- (?:\[\d+\] )?AX/.exec(lines[above]) ?? []

        if (indent !== undefined && indent.length < depth) {
          kept.add(above)
          depth = indent.length
        }
      }
    }
  }

  return lines.filter((
    _,
    index,
  ) => kept.has(index))
}

const read = ({ name }) => existsSync(at({ name })) ? readFileSync(
  at({ name }),
  'utf8',
) : undefined
const note = ({
  name,
  line,
}) => appendFileSync(
  at({ name }),
  `${JSON.stringify(line)}\n`,
)
const [
  command,
  ...args
] = process.argv.slice(2)
const socket = args[args.indexOf('--socket') + 1]

const runs = () => new Promise(resolve => {
  const client = connect(socket)
  client.on(
    'connect',
    () => {
      client.destroy()
      resolve(true)
    },
  )
  client.on(
    'error',
    () => resolve(false),
  )
})
const needsNoDriver = command === 'serve' || args.includes('--direct')

if (!needsNoDriver && !await runs()) {
  console.error('Cua Driver daemon is not running')
  process.exit(1)
}

const holdsPolicy = () => read({ name: 'unguarded' }) === undefined

if (command === 'mcp' && !args.includes('--direct') && !holdsPolicy()) {
  console.error('The daemon does not enforce the configured application exclusions. Start it with the same policy file.')
  process.exit(1)
}

if (command === 'serve') {
  const policy = process.env.CUA_DRIVER_POLICY_FILE
  const {
    password_managers: hidesPasswords,
    exclude_bundle_ids: hidden,
  } = JSON.parse(readFileSync(
    policy,
    'utf8',
  )).excluded_apps

  if (!hidesPasswords && !hidden.length) {
    console.error('invalid policy: excluded_apps must enable password_managers or specify exclusions')
    process.exit(1)
  }

  note({
    name: 'starts.jsonl',
    line: {
      pid: process.pid,
      args,
      reports: process.env.CUA_DRIVER_RS_TELEMETRY_ENABLED,
      policy: JSON.parse(readFileSync(
        policy,
        'utf8',
      )),
    },
  })
  rmSync(
    at({ name: 'unguarded' }),
    { force: true },
  )

  while (!args.includes('--no-permissions-gate') && read({ name: 'opening' }) !== undefined) {
    await delay(POLL_MS)
  }

  rmSync(
    socket,
    { force: true },
  )
  const server = createServer(client => client.on(
    'data',
    text => {
      if (String(text) === 'stop') {
        client.end()
        server.close(() => process.exit(0))
        rmSync(
          socket,
          { force: true },
        )
      }
    },
  ).on(
    'error',
    () => {},
  ))
  server.listen(socket)
} else if (command === 'stop') {
  const client = connect(
    socket,
    () => client.write('stop'),
  )
  client.on(
    'close',
    () => process.exit(0),
  )
} else if (command === 'status') {
  console.log(`Cua Driver daemon is running\n  user policy: configured=${holdsPolicy()}, active=${holdsPolicy()}, valid=true`)
} else if (command === 'permissions') {
  if (read({ name: 'slow' }) !== undefined) {
    writeFileSync(
      at({ name: 'asked' }),
      'yes',
    )
  }

  while (read({ name: 'slow' }) !== undefined) {
    await delay(POLL_MS)
  }

  console.log(read({ name: 'permissions.json' }) ?? '{"accessibility":true,"screen_recording":true}')
} else if (command === 'mcp') {
  await serveAgent()
}

async function serveAgent() {
  if (!args.includes('--direct')) {
    connect(socket).on(
      'error',
      () => {},
    )
      .on(
        'close',
        () => process.exit(1),
      )
  }

  let app
  let shownWindow
  let boundsAtLook
  let known
  let view = 0
  let looksBefore
  let readsAll = false
  let readsBefore = READS_BEFORE
  let fields = {}
  const say = ({ message }) => process.stdout.write(`${JSON.stringify({
    jsonrpc: '2.0',
    ...message,
  })}\n`)
  const answer = ({
    texts,
    isError = false,
    meta,
    picture = false,
  }) => ({
    content: [
      ...texts.map(text => ({
        type: 'text',
        text,
      })),
      ...picture ? [
        {
          type: 'image',
          mimeType: 'image/jpeg',
          data: JPEG,
        },
      ] : [],
    ],
    isError,
    _meta: meta,
  })

  const appName = () => read({ name: 'app' }) ?? 'Google Chrome'

  // KEEP: As the real one has them, the front one last. sister adds one in front of all others.
  const isWorkedIn = () => read({ name: 'sister' }) !== undefined && read({ name: 'front' }) !== '31'

  const hasQuit = () => read({ name: 'quits' }) !== undefined

  const windowsNow = () => [
    ...JSON.parse(read({ name: 'windows' }) ?? '[{"window_id":31,"title":"Casa Oliva"}]'),
    ...read({ name: 'sister' }) === undefined ? [] : [
      {
        window_id: 32,
        title: 'Mail',
      },
    ],
  ].map((
    window,
    order,
  ) => ({
    pid: 1369,
    z_index: order,
    app_name: appName(),
    is_on_screen: true,
    layer: 0,
    bounds: {
      x: 0,
      y: 0,
      width: 1000,
      height: 674,
    },
    ...window,
  }))

  const keepWindows = ({ windows }) => writeFileSync(
    at({ name: 'windows' }),
    JSON.stringify(windows.filter(({ window_id: id }) => id !== 32)),
  )

  // KEEP: As the real browser does it: a window nobody sees comes with the new one, and a list of suggestions is a window too, above the others.
  const openWindow = ({
    title,
    isBrowserWindow = false,
  }) => {
    const next = Math.max(...windowsNow().map(({ window_id: id }) => id)) + 10
    keepWindows({
      windows: [
        ...windowsNow(),
        ...isBrowserWindow ? [
          {
            window_id: next + 1,
            title: '',
            layer: 101,
          },
          {
            window_id: next + 2,
            title: '',
            is_on_screen: false,
          },
        ] : [],
        {
          window_id: next,
          title,
        },
      ],
    })
  }

  const windowToShow = ({ asked }) => {
    const now = windowsNow().filter(window => window.is_on_screen && window.layer === 0)
      .map(({ window_id: id }) => id)
    const opened = now.filter(id => known && !known.includes(id))
    const stays = now.includes(shownWindow) ? shownWindow : undefined
    const left = now.length === 1 ? now[0] : undefined
    known = now

    return asked ?? left ?? (opened.length === 1 ? opened[0] : stays) ?? now.at(-1)
  }

  const fade = ({
    window,
    reads,
  }) => writeFileSync(
    at({ name: 'fading' }),
    JSON.stringify({
      window,
      reads,
    }),
  )

  const fadingNow = () => {
    const fading = read({ name: 'fading' })

    return fading === undefined ? undefined : JSON.parse(fading)
  }

  const profilesByWindow = () => JSON.parse(read({ name: 'profiles' }) ?? '{}')

  const titleOf = ({ window }) => {
    const { title } = windowsNow().find(({ window_id: id }) => id === window) ?? { title: 'New Tab' }
    const profile = profilesByWindow()[window]

    return profile === undefined ? 'New Tab' : `${title} - Google Chrome - ${profile}`
  }

  const listed = ({ window = shownWindow } = {}) => {
    if (window !== undefined && window === fadingNow()?.window) {
      return `Current view 0 · window ${window}\n- [0] AXWindow "New Tab"`
    }

    if (window !== undefined && window !== 31) {
      return read({ name: `window-${window}` }) ?? [
        `Current view 0 · window ${window}`,
        `- [0] AXWindow "${titleOf({ window })}"`,
        '- [1] AXTextField "Address and search bar" = "news.example"',
        '- [2] AXTextField "Name"',
        ...WINDOW_BUTTONS,
      ].join('\n')
    }

    const other = read({ name: 'window' })

    if (other !== undefined) {
      return other
    }

    let text = recorded.window.replace(
      'localhost:8123',
      read({ name: 'address' }) ?? 'localhost:8123',
    )

    for (const [
      name,
      value,
    ] of Object.entries(fields)) {
      text = text.replace(
        new RegExp(`AXTextField "${name}"(?: = ".*?")?`),
        `AXTextField "${name}" = "${value}"`,
      )
    }

    return text
  }

  const menuNow = () => JSON.parse(read({ name: 'menu' }) ?? '[]')

  // KEEP: What the window holds, not what its texts say: a line inside a text of several lines is no control.
  const elements = ({
    query,
    window,
  } = {}) => {
    const given = read({ name: 'elements' })

    if (given !== undefined) {
      return JSON.parse(given)
    }

    if (query === 'AXMenuBarItem') {
      return [
        'Chrome',
        menuNow()[0],
      ].map(title => ({
        role: query,
        title,
      }))
    }

    const found = []
    let insideText = false
    const windowButtons = [
      'AXCloseButton',
      'AXFullScreenButton',
      'AXMinimizeButton',
    ]

    const lines = listed({ window }).split('\n')
      .slice(1)
    const end = lines.findIndex(line => line.startsWith(NOT_READ))

    for (const line of query || end === -1 ? lines : lines.slice(
      0,
      end,
    )) {
      const [
        , number,
        role,
        title,
        value,
      ] = insideText ? [] : /^\s*- \[(\d+)\] (\S+)(?: "(.*?)")?(?: = "(.*?)")?/.exec(line) ?? []

      if (number !== undefined) {
        found.push({
          element_index: Number(number),
          role,
          subrole: /^ - \[\d+\] AXButton(?: \[|$)/.test(line) ? windowButtons.shift() : undefined,
          title,
          value,
        })
      }

      if (line.split('"').length % 2 === 0) {
        insideText = !insideText
      }
    }

    const terms = typeof query === 'string' ? query.toLowerCase().split('|') : undefined

    return terms ? found.filter(({
      role,
      title = '',
      value = '',
    }) => terms.some(term => `${role}\n${title}\n${value}`.toLowerCase().includes(term))) : found
  }

  const boundsOfShown = () => JSON.stringify(windowsNow()
    .find(({ window_id: id }) => id === shownWindow)?.bounds)

  const seen = ({
    query,
    image_only: imageOnly,
  } = {}) => {
    boundsAtLook = boundsOfShown()
    // KEEP: As a real browser does it: the page before, then for a moment none, then the new one.
    const arrives = read({ name: 'arrives' })
    const loads = {
      1: arrives?.replace(
        /^.*AXWebArea.*$/m,
        '- [10] AXWebArea',
      ),
      0: arrives,
    }[looksBefore]

    if (loads !== undefined) {
      writeFileSync(
        at({ name: 'window' }),
        loads,
      )
    }

    looksBefore = looksBefore ? looksBefore - 1 : undefined
    const terms = query?.toLowerCase().split('|')
    const lines = listed().split('\n')
      .slice(1)
    const cut = lines.findIndex(line => line.startsWith('Partial accessibility context'))
    readsAll = Boolean(terms)
    const whole = lines.slice(
      0,
      cut === -1 ? undefined : cut + 1,
    )
    const rows = terms ? foundWithTheirParents({
      lines,
      terms,
    }) : whole

    return [
      `Current view ${++view} · window ${shownWindow}`,
      ...imageOnly ? [] : rows,
    ].join('\n')
  }

  const labelAt = ({
    row,
    name,
  }) => {
    const labels = listed().split('\n')
      .flatMap(line => {
        const [
          , number,
          label = '',
        ] = /^\s*- \[(\d+)\] \S+(?: = )?(?: ?"(.*?)")?(?= = "| \(| \[|$)/.exec(line) ?? []

        return number === undefined ? [] : [
          {
            number: Number(number),
            label,
          },
        ]
      })

    if (row !== undefined) {
      return labels.findLast(({ number }) => number === row)?.label
    }

    const wanted = name?.toLowerCase()
    const exact = labels.find(({ label }) => label.toLowerCase() === wanted)
    const near = labels.find(({ label }) => label.toLowerCase().split(' ')
      .some(word => word.startsWith(wanted)))

    return (exact ?? near)?.label
  }

  const typeByLetter = async ({ text }) => {
    for (const letter of text) {
      appendFileSync(
        at({ name: 'typed' }),
        letter,
      )
      await delay(POLL_MS)
    }
  }

  const act = async ({ action }) => {
    while (existsSync(at({ name: 'hold' }))) {
      await delay(POLL_MS)
    }

    const [
      kind,
      target,
    ] = Object.entries(action)[0]
    const text = target.value ?? ''
    const label = labelAt(target)

    if (text.length > LONG_TEXT) {
      await typeByLetter({ text })
    } else if (kind === 'type' && label) {
      fields = {
        ...fields,
        [label]: text,
      }
    }

    note({
      name: 'steps.jsonl',
      line: {
        agent: process.pid,
        kind,
        label,
        action,
      },
    })
  }

  const ownersHand = ({ name }) => async ({ given }) => {
    const isFromMenu = name === 'invoke_menu'
    const [
      menu,
      ...entries
    ] = menuNow()

    if (isFromMenu && !(given.path[0] === menu && entries.includes(given.path[1]))) {
      return answer({
        texts: [`"${given.path[1]}" was not found`],
        isError: true,
      })
    }

    const isCmdN = name === 'press_key' && given.key === 'n' && given.modifiers?.includes('cmd')

    if (isFromMenu || isCmdN) {
      const before = windowsNow().map(({ window_id: id }) => id)
      openWindow({
        title: 'New Tab',
        isBrowserWindow: true,
      })
      const opened = windowsNow().find(({
        window_id: id,
        title,
      }) => title && !before.includes(id))
      const profiles = profilesByWindow()
      const takesKeys = given.target?.window_id ?? given.window_id
      const profile = isFromMenu ? given.path[1] : profiles[takesKeys]

      if (profile !== undefined) {
        writeFileSync(
          at({ name: 'profiles' }),
          JSON.stringify({
            ...profiles,
            [opened.window_id]: profile,
          }),
        )
      }

      const alongside = read({ name: 'alongside' })

      if (alongside !== undefined) {
        openWindow({ title: alongside })
      }

      if (read({ name: 'tabbed' }) !== undefined) {
        keepWindows({
          windows: windowsNow().map(window => before.includes(window.window_id) ? {
            ...window,
            is_on_screen: false,
          } : window),
        })
      }

      if (read({ name: 'visited' }) !== undefined) {
        note({
          name: 'entered',
          line: 'here',
        })
      }
    }

    if (name === 'set_window_frame') {
      const {
        window_id: moved,
        x,
        y,
        width,
        height,
      } = given
      keepWindows({
        windows: windowsNow().map(window => window.window_id === moved ? {
          ...window,
          bounds: {
            x,
            y,
            width,
            height,
          },
        } : window),
      })
    }

    const { text = '' } = given

    if (text.length > LONG_TEXT) {
      await typeByLetter({ text })
    }

    note({
      name: 'hands.jsonl',
      line: {
        name,
        ...given,
      },
    })

    return answer({ texts: ['Sent, effect not verified'] })
  }

  const tools = {
    click: ownersHand({ name: 'click' }),
    type_text: ownersHand({ name: 'type_text' }),
    press_key: ownersHand({ name: 'press_key' }),
    invoke_menu: ownersHand({ name: 'invoke_menu' }),
    scroll: ownersHand({ name: 'scroll' }),
    set_window_frame: ownersHand({ name: 'set_window_frame' }),
    list_windows: ({ given: { pid } }) => {
      if (hasQuit()) {
        return answer({
          texts: ['no such process'],
          isError: true,
        })
      }

      const fading = fadingNow()

      if (fading?.reads === 0) {
        rmSync(at({ name: 'fading' }))
        keepWindows({ windows: windowsNow().filter(({ window_id: id }) => id !== fading.window) })
      } else if (fading) {
        fade({
          window: fading.window,
          reads: fading.reads - 1,
        })
      }

      const returns = read({ name: 'returns' })
      readsBefore = returns === undefined ? READS_BEFORE : readsBefore - 1

      if (readsBefore === 0) {
        rmSync(at({ name: 'returns' }))
        openWindow({ title: returns })
      }

      const windows = windowsNow().filter(window => pid === undefined || window.pid === pid)

      return {
        ...answer({ texts: ['Found windows'] }),
        structuredContent: { windows },
      }
    },
    list_apps: () => ({
      ...answer({ texts: ['Found apps'] }),
      structuredContent: {
        apps: [
          {
            name: appName(),
            pid: 1369,
            running: !hasQuit(),
            active: isWorkedIn() || read({ name: 'entered' }) !== undefined,
            bundle_id: 'com.example.browser',
            launch_path: `/Applications/${appName()}.app`,
          },
          {
            name: 'Rechner',
            pid: 0,
            running: false,
            bundle_id: 'com.apple.calculator',
            launch_path: '/System/Applications/Calculator.app',
          },
        ],
      },
    }),
    apps: ({
      given: {
        select,
        launch,
      },
    }) => {
      if (launch !== undefined) {
        note({
          name: 'launched.jsonl',
          line: launch,
        })
        keepWindows({
          windows: windowsNow().map(window => ({
            ...window,
            is_on_screen: true,
          })),
        })
      }

      const pid = launch === undefined ? select : 1369

      if (pid !== undefined && hasQuit()) {
        return answer({
          texts: ['window discovery failed: permission_denied: An excluded application or an unverified target cannot be read or controlled. Nothing was done.'],
          isError: true,
        })
      }

      if (pid !== undefined && !windowsNow().some(window => window.is_on_screen)) {
        return answer({
          texts: ['no visible window for that process. Call apps to list apps'],
          isError: true,
        })
      }

      app = pid
      shownWindow = undefined
      known = undefined

      const selected = recorded.selected.replace(
        'Google Chrome',
        appName(),
      )
      const windows = windowsNow().filter(({ layer }) => layer === 0)
      const front = windows.at(-1)
      const theApp = {
        app: appName(),
        pid: 1369,
        title: front.title,
        window_id: front.window_id,
        windows: windows.map(({
          window_id: id,
          title,
        }) => ({
          front: id === front.window_id,
          title,
          window_id: id,
        })),
      }
      const finder = {
        app: 'Finder',
        pid: 353,
        title: 'Recents',
        window_id: 49,
        windows: [
          {
            front: true,
            title: 'Recents',
            window_id: 49,
          },
        ],
      }
      const apps = isWorkedIn() ? [
        theApp,
        finder,
      ] : [
        finder,
        theApp,
      ]
      const list = recorded.apps.replace(
        /frontmost first: .*\. Selected/,
        () => `frontmost first: ${read({ name: 'scrambled' }) ?? JSON.stringify(apps)}. Selected`,
      )

      return answer({ texts: [pid === undefined ? list : selected] })
    },
    computer: async ({
      given: {
        actions = [],
        view: from,
        ...how
      },
      token,
    }) => {
      if (!app) {
        return answer({
          texts: [recorded.noApp],
          isError: true,
        })
      }

      if (read({ name: 'garble' }) !== undefined) {
        process.stdout.write('{"jsonrpc":"2.0","id":4,"result":{"content":[{"type":"image","data":"/9j/4AAQ\n')

        return new Promise(() => {})
      }

      if (!Number.isInteger(how.wait_ms ?? 0)) {
        throw new Error(`Invalid program, nothing sent: invalid type: string "${how.wait_ms}", expected u64`)
      }

      if (actions.some(({ shortcut = 'find' }) => !SHORTCUTS.includes(shortcut))) {
        return answer({
          texts: [
            'No actions sent.\nunsupported shortcut',
            seen(how),
          ],
          isError: true,
        })
      }

      const readRows = elements({ query: readsAll }).map(({ element_index: row }) => row)
      const pressesUnread = listed().includes(NOT_READ) && actions.some(action => {
        const { row } = Object.values(action)[0]

        return row !== undefined && !readRows.includes(row)
      })

      if (pressesUnread) {
        return answer({
          texts: [
            'No actions sent.\nunknown row in this view',
            seen(how),
          ],
          isError: true,
        })
      }

      const isOpen = windowsNow().some(({ window_id: id }) => id === how.window)

      if (how.window !== undefined && !isOpen) {
        return answer({
          texts: ['window outside authorized app. Observe again before deciding whether to retry.'],
          isError: true,
        })
      }

      const unsettled = read({ name: 'unsettled' })

      if (!actions.length && unsettled !== undefined) {
        rmSync(at({ name: 'unsettled' }))

        return answer({
          texts: [unsettled],
          isError: true,
        })
      }

      if (!actions.length && read({ name: 'interrupted' }) !== undefined) {
        rmSync(at({ name: 'interrupted' }))
        const { window_id: other } = windowsNow()[0]

        return answer({
          texts: [`Window ${other} (read only). Use {} if further input is needed.`],
          picture: true,
        })
      }

      const refuses = read({ name: 'refuses' })

      if (actions.length && refuses !== undefined) {
        rmSync(at({ name: 'refuses' }))

        return answer({
          texts: [
            `0/${actions.length} OK, ${actions.length - 1} unattempted. Check effects before retrying.`,
            `1. ${Object.keys(actions[0])[0]} error: ${refuses}`,
            seen(how),
          ],
          isError: true,
        })
      }

      const before = known
      const listNow = () => JSON.stringify(Object.fromEntries(windowsNow().map(({
        window_id: id,
        title,
        bounds,
      }) => [
        id,
        {
          title,
          bounds,
        },
      ])))

      if (!actions.length) {
        shownWindow = windowToShow({ asked: how.window })
      }

      if (actions.length && from !== view) {
        return answer({
          texts: [
            'This view was used or replaced. Nothing was sent.',
            seen(how),
          ],
          isError: true,
        })
      }

      if (actions.length && boundsOfShown() !== boundsAtLook) {
        return answer({
          texts: [
            'No actions sent.\nTarget window bounds changed before input.',
            seen(how),
          ],
          isError: true,
        })
      }

      let stopped = ''

      for (const [
        index,
        action,
      ] of actions.entries()) {
        await act({ action })

        const shifts = read({ name: 'shifts' })

        if (action.set && shifts !== undefined) {
          rmSync(at({ name: 'shifts' }))
          writeFileSync(
            at({ name: 'window' }),
            shifts,
          )
        }

        if (action.key === 'enter' && read({ name: 'arrives' }) !== undefined) {
          looksBefore = LOOKS_BEFORE
        }

        const suggests = read({ name: 'suggests' })
        const field = action.click ?? action.type ?? {}
        const opensList = suggests !== undefined && labelAt(field) === suggests

        const swapped = read({ name: 'swaps' })
        const swapsField = action.click && swapped !== undefined && labelAt(field) === swapped

        if (swapsField && index + 1 < actions.length) {
          stopped = [
            `${index + 1}/${actions.length} OK, ${actions.length - index - 1} unattempted. Check effects before retrying.`,
            `Stopped before action ${index + 2}: control changed or is no longer visible.`,
          ].join('\n')

          break
        }

        if (opensList && index + 1 < actions.length) {
          rmSync(at({ name: 'suggests' }))

          if (read({ name: 'visits' }) !== undefined) {
            note({
              name: 'sister',
              line: 'here',
            })
          }

          stopped = [
            `${index + 1}/${actions.length} OK, ${actions.length - index - 1} unattempted. Check effects before retrying.`,
            `Stopped before action ${index + 2}: window changed.`,
          ].join('\n')

          break
        }

        say({
          message: {
            method: 'notifications/progress',
            params: {
              message: 'Step returned OK',
              progress: index + 1,
              progressToken: token,
              total: actions.length,
            },
          },
        })
      }

      if (actions.length) {
        const opens = read({ name: 'opens' })
        const closes = read({ name: 'closes' })

        if (opens !== undefined) {
          rmSync(at({ name: 'opens' }))
          openWindow({ title: opens })
        }

        if (closes !== undefined) {
          rmSync(at({ name: 'closes' }))
          keepWindows({ windows: windowsNow().filter(({ window_id: id }) => id !== shownWindow) })
        }

        if (read({ name: 'hides' }) !== undefined) {
          rmSync(at({ name: 'hides' }))
          keepWindows({
            windows: windowsNow().map(window => ({
              ...window,
              is_on_screen: window.is_on_screen && window.window_id !== shownWindow,
            })),
          })
        }

        if (read({ name: 'fades' }) !== undefined) {
          rmSync(at({ name: 'fades' }))
          fade({
            window: shownWindow,
            reads: READS_BEFORE,
          })
        }

        if (hasQuit()) {
          return answer({
            texts: [
              '0/1 OK, 0 unattempted. Missing receipt. Last action may have run.',
              'authorized process ended or identity unavailable. Use apps to select an app.',
            ],
            isError: true,
          })
        }

        if (!windowsNow().some(window => window.is_on_screen)) {
          return answer({
            texts: [
              '1/1 OK, 0 unattempted. Check effects before retrying.\nOutcome unconfirmed. Do not repeat one-time actions.',
              'authorized app has no visible windows. Observe again before deciding whether to retry.',
            ],
            isError: true,
          })
        }

        shownWindow = windowToShow({})
      }

      const windowsChanged = JSON.stringify(before) !== JSON.stringify(known)
      const popsUp = Boolean(stopped) || read({ name: 'popup' }) !== undefined && how.window === undefined

      const told = answer({
        texts: [
          ...actions.length ? [stopped || recorded.sent] : [],
          ...windowsChanged ? [`Windows: ${listNow()}`] : [],
          popsUp ? `Windows: {"31":{"title":"Casa Oliva"},"90":{"title":""}}\nCurrent view ${++view} · window 90\n- [0] AXWindow\n - [1] AXList "Autofill"` : seen(how),
        ],
        meta: popsUp ? undefined : {
          'ai.cua/live': {
            ...recorded.meta['ai.cua/live'],
            window: shownWindow,
          },
        },
        isError: Boolean(stopped),
        picture: true,
      })

      return {
        ...told,
        ...JSON.parse(read({ name: 'aside' }) ?? '{}'),
      }
    },
    bring_to_front: ({ given: { window_id: window } }) => {
      writeFileSync(
        at({ name: 'front' }),
        String(window),
      )

      return answer({ texts: [`Brought window ${window} to the front.`] })
    },
    get_window_state: ({
      given: {
        pid,
        window_id: window,
        tree_format: format,
        full_output: isWhole,
        query,
      },
    }) => isWhole ? {
      ...answer({ texts: ['(tree is in structuredContent.tree_markdown)'] }),
      structuredContent: { tree_markdown: read({ name: 'tree' }) },
    } : format === 'elements' ? {
      ...answer({ texts: ['(tree is in structuredContent.elements)'] }),
      structuredContent: {
        elements: elements({
          query,
          window,
        }),
      },
    } : read({ name: 'locked' }) === undefined ? {
      content: [
        {
          type: 'image',
          mimeType: 'image/jpeg',
          data: JPEG,
        },
        {
          type: 'text',
          text: `window_id=${window} pid=${pid} size=1000x674`,
        },
      ],
      structuredContent: {
        screenshot_width: 1000,
        screenshot_height: 674,
      },
    } : answer({
      texts: ['screen_locked: unlock the Mac first'],
      isError: true,
    }),
  }

  const methods = {
    initialize: () => recorded.initialize,
    'tools/list': () => recorded.tools,
    'resources/list': () => recorded.resources,
    'resources/read': ({ uri }) => ({
      contents: [
        {
          uri,
          mimeType: 'text/markdown',
          text: 'Cua’s own guide, word for word',
        },
      ],
    }),
    'tools/call': ({
      name,
      arguments: given,
      _meta: meta,
    }) => tools[name]({
      given,
      token: meta?.progressToken,
    }),
  }

  let busy = false

  const called = async ({ params }) => {
    busy = true
    await delay(POLL_MS)

    try {
      return { result: await methods['tools/call'](params) }
    } catch ({ message }) {
      return {
        error: {
          code: -32602,
          message,
        },
      }
    } finally {
      busy = false
    }
  }

  const replyTo = async ({
    method,
    params,
  }) => {
    if (method !== 'tools/call') {
      return { result: await methods[method](params) }
    }

    return busy ? {
      error: {
        code: -32000,
        message: 'A call is in progress. No actions queued.',
      },
    } : called({ params })
  }

  createInterface({ input: process.stdin }).on(
    'line',
    async line => {
      const {
        id,
        method,
        params = {},
      } = JSON.parse(line)

      if (id !== undefined) {
        say({
          message: {
            id,
            ...await replyTo({
              method,
              params,
            }),
          },
        })
      }
    },
  )
    .on(
      'close',
      () => process.exit(0),
    )
}
