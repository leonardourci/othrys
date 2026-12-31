#!/usr/bin/env node
// KEEP: Stands in for Cua Driver and answers with what the real one said, kept in recorded.json.
// In $COMPUTER_FIXTURE it notes each start in starts.jsonl and each step that reached a window in steps.jsonl.
// While the file hold exists there, a step waits. A long text goes letter by letter into typed, as on a real Mac.
// Rows below a line that begins with “Partial accessibility context” were cut off the list: only the window's elements have them.
// elements gives the window's elements themselves, for names that a line cannot tell apart from the rest of its row.
// app changes the name of the app, address the address its window shows, window the whole list of its controls, and permissions.json what the Mac allows.
// sister puts another window of the same app in front of all others, until front names the one that was brought up.
// popup makes it show the browser's list of suggestions, a window of its own, unless a window is asked for.
// While slow exists there, it waits before it says what the Mac allows. In asked it notes that question.
// While opening exists there, a driver that shows its window for the two switches is not up yet.
// unguarded makes it run without its policy, which refuses every connection as the real one does; garble makes it answer half a line.
// Like the real one it takes a view once, filters by query, and presses a control when a word of its label starts with the name.
import { appendFileSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, connect } from 'node:net'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { setTimeout as delay } from 'node:timers/promises'

const POLL_MS = 5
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
  let shownWindow = 31
  let view = 0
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

  const listed = () => {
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

  // KEEP: What the window holds, not what its texts say: a line inside a text of several lines is no control.
  const elements = () => {
    const given = read({ name: 'elements' })

    if (given !== undefined) {
      return JSON.parse(given)
    }

    const found = []
    let insideText = false

    for (const line of listed().split('\n')
      .slice(1)) {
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
          title,
          value,
        })
      }

      if (line.split('"').length % 2 === 0) {
        insideText = !insideText
      }
    }

    return found
  }

  const seen = ({
    query,
    image_only: imageOnly,
  } = {}) => {
    const terms = query?.toLowerCase().split('|')
    const lines = listed().split('\n')
      .slice(1)
    const cut = lines.findIndex(line => line.startsWith('Partial accessibility context'))
    const rows = lines.slice(
      0,
      cut === -1 ? undefined : cut + 1,
    )
      .filter(row => !imageOnly && (!terms || terms.some(term => row.toLowerCase().includes(term))))

    return [
      `Current view ${++view} · window ${shownWindow}`,
      ...rows,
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
    scroll: ownersHand({ name: 'scroll' }),
    apps: ({ given: { select } }) => {
      app = select

      const selected = recorded.selected.replace(
        'Google Chrome',
        read({ name: 'app' }) ?? 'Google Chrome',
      )

      const wasBroughtUp = read({ name: 'front' }) === '31'
      const isInFront = wasBroughtUp || read({ name: 'sister' }) === undefined
      const inFront = isInFront ? recorded.apps : `Apps with visible windows, frontmost first: ${JSON.stringify([
        {
          app: 'Google Chrome',
          pid: 1369,
          title: 'Mail',
          window_id: 32,
          windows: [
            {
              front: true,
              title: 'Mail',
              window_id: 32,
            },
            {
              front: false,
              title: 'Casa Oliva',
              window_id: 31,
            },
          ],
        },
      ])}. Selected: none.`

      return answer({ texts: [select ? selected : inFront] })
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

      shownWindow = how.window ?? shownWindow

      if (actions.length && from !== view) {
        return answer({
          texts: [
            'This view was used or replaced. Nothing was sent.',
            seen(how),
          ],
          isError: true,
        })
      }

      for (const [
        index,
        action,
      ] of actions.entries()) {
        await act({ action })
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

      const popsUp = read({ name: 'popup' }) !== undefined && how.window === undefined

      return answer({
        texts: [
          ...actions.length ? [recorded.sent] : [],
          popsUp ? `Windows: {"31":{"title":"Casa Oliva"},"90":{"title":""}}\nCurrent view ${++view} · window 90\n- [0] AXWindow\n - [1] AXList "Autofill"` : seen(how),
        ],
        meta: popsUp ? undefined : {
          'ai.cua/live': {
            ...recorded.meta['ai.cua/live'],
            window: shownWindow,
          },
        },
        picture: true,
      })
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
      },
    }) => format === 'elements' ? {
      ...answer({ texts: ['(tree is in structuredContent.elements)'] }),
      structuredContent: { elements: elements() },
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
