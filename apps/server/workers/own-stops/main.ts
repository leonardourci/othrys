// Runs as `pkill`, `killall` and `tmux kill-server` for the agents Othrys starts; folder.ts writes the commands that call it.
import { spawnSync } from 'node:child_process'
import { constants } from 'node:os'
import { basename } from 'node:path'

const LISTING_BYTES = 64 * 1024 * 1024
const SHOWN = 5
const LINUX_KEPT_NAME_LENGTH = 15
const NO_MATCH = 1
const FAILED = 3

const [
  real = '',
  ...args
] = process.argv.slice(2)
const name = basename(real)

interface Row {
  parent: number
  command: string
  environment: string
}

class Refused extends Error {}

const read = ({
  command,
  args,
}: {
  command: string
  args: string[]
}) => spawnSync(
  command,
  args,
  {
    encoding: 'utf8',
    maxBuffer: LISTING_BYTES,
  },
)

function listing({ options }: { options: string }): Map<number, {
  parent: number
  text: string
}> {
  const {
    status,
    stdout,
  } = read({
    command: 'ps',
    args: [
      options,
      '-o',
      'pid=,ppid=,command=',
    ],
  })

  if (status !== 0) {
    throw new Refused('could not list processes, so nothing was stopped')
  }

  const found = stdout.split('\n').flatMap(line => {
    const row = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line)

    return row ? [row] : []
  })

  return new Map(found.map(([
    , pid,
    parent,
    text = '',
  ]) => [
    Number(pid),
    {
      parent: Number(parent),
      text,
    },
  ]))
}

function processes(): Map<number, Row> {
  const plain = listing({ options: 'axww' })
  // `e` adds the environment after the command. A command can mention an agent too, so only what follows it counts.
  const full = listing({ options: 'axeww' })

  return new Map([...plain].map(([
    pid,
    {
      parent,
      text,
    },
  ]) => {
    const extended = full.get(pid)?.text ?? ''

    return [
      pid,
      {
        parent,
        command: text,
        environment: extended.startsWith(text) ? extended.slice(text.length) : '',
      },
    ]
  }))
}

const agentIn = ({ environment }: Row) => /\sOTHRYS_AGENT=(\S+)/.exec(environment)?.[1]
const isTmux = ({ command }: Row) => /^(?:\S*\/)?tmux(?::|\s|$)/.test(command)

let panes: Map<number, string> | undefined

function paneAgent({ pane }: { pane: number }): string | undefined {
  panes ??= new Map((read({
    command: 'tmux',
    args: [
      'list-panes',
      '-a',
      '-F',
      '#{pane_pid} #{@othrys-agent}',
    ],
  }).stdout ?? '').split('\n').map(line => line.split(' '))
    .map(([
      pid,
      agent = '',
    ]) => [
      Number(pid),
      agent,
    ]))

  return panes.get(pane) || undefined
}

function ancestry({
  rows,
  pid,
}: {
  rows: Map<number, Row>
  pid: number
}): number[] {
  const line: number[] = []
  const seen = new Set<number>()
  let at = pid
  let row = rows.get(at)

  while (row && !seen.has(at)) {
    seen.add(at)
    line.push(at)
    at = row.parent
    row = rows.get(at)
  }

  return line
}

// The nearest agent above a process, whose id is in the environment of all it starts. An agent further up does not count:
// one that started the Othrys server would own every other agent's programs.
function startedBy({
  rows,
  pid,
}: {
  rows: Map<number, Row>
  pid: number
}): string | undefined {
  let child = pid
  const agents: string[] = []

  for (const at of ancestry({
    rows,
    pid,
  })) {
    const row = rows.get(at)!
    const agent = agentIn(row)

    if (isTmux(row)) {
      // Panes inherit the environment of whoever happened to start the shared tmux server, so there the session's mark counts.
      return agents.find(id => id !== agent) ?? paneAgent({ pane: child })
    }

    if (agent) {
      agents.push(agent)
    }

    child = at
  }

  return agents[0]
}

function signalNumber({ text }: { text: string }): number | undefined {
  if (/^\d+$/.test(text)) {
    return Number(text)
  }

  const signal = `SIG${text.toUpperCase().replace(
    /^SIG/,
    '',
  )}`

  return constants.signals[signal as NodeJS.Signals]
}

function takeSignal({ options }: { options: string[] }): {
  signal: number
  rest: string[]
} {
  const rest: string[] = []
  let signal: number = constants.signals.SIGTERM

  for (let index = 0; index < args.length; index++) {
    const arg = args[index]!
    const [
      option,
      value,
    ] = arg.split('=')

    if (options.includes(option!)) {
      const text = value ?? args[++index] ?? ''
      const chosen = signalNumber({ text })

      if (chosen === undefined) {
        throw new Refused(`unknown signal: ${text}`)
      }

      signal = chosen
      continue
    }

    const short = arg.startsWith('-') ? signalNumber({ text: arg.slice(1) }) : undefined

    if (short === undefined) {
      rest.push(arg)
    } else {
      signal = short
    }
  }

  return {
    signal,
    rest,
  }
}

function killallSearches({ rest }: { rest: string[] }): string[][] {
  const linux = process.platform === 'linux'
  const names: string[] = []
  const options: string[] = []
  let exact = true

  for (let index = 0; index < rest.length; index++) {
    const arg = rest[index]!

    if (arg === '-u' || arg === '--user') {
      options.push(
        '-u',
        rest[++index] ?? '',
      )
    } else if (arg === '-r' || arg === '--regexp' || arg === '-m') {
      exact = false
    } else if (linux && (arg === '-I' || arg === '--ignore-case')) {
      options.push('-i')
    } else if (!arg.startsWith('-')) {
      names.push(arg)
    }
  }

  if (!names.length) {
    return [options]
  }

  return names.map(name => {
    const pattern = name.replace(
      /[.*+?^${}()|[\]\\]/g,
      '\\$&',
    )

    if (!exact) {
      return [
        ...options,
        name,
      ]
    }

    return linux && name.length > LINUX_KEPT_NAME_LENGTH ? [
      ...options,
      '-f',
      `^([^ ]*/)?${pattern}( |$)`,
    ] : [
      ...options,
      '-x',
      pattern,
    ]
  })
}

function pgrepMatches({ search }: { search: string[] }): number[] {
  const {
    status,
    stdout,
    stderr,
  } = read({
    command: 'pgrep',
    args: search,
  })

  if (status !== 0 && status !== NO_MATCH) {
    throw new Refused(stderr?.trim() || 'could not search processes, so nothing was stopped')
  }

  return stdout.split('\n').filter(Boolean)
    .map(line => Number.parseInt(
      line,
      10,
    ))
}

function named({ pids }: { pids: number[] }): string[] {
  const listed = read({
    command: 'ps',
    args: [
      '-o',
      'pid=,comm=',
      '-p',
      pids.join(','),
    ],
  }).stdout.split('\n').map(line => /^\s*(\d+)\s+(.*?)\s*$/.exec(line))

  return pids.map(pid => {
    const program = listed.find(row => Number(row?.[1]) === pid)?.[2]

    return `${program ? basename(program) : 'ended'} (${pid})`
  })
}

function report({
  done,
  own,
  others,
}: {
  done: string
  own: string[]
  others: string[]
}): void {
  const list = ({ names }: { names: string[] }) => {
    const more = names.length - SHOWN

    return `${names.slice(
      0,
      SHOWN,
    ).join(', ')}${more > 0 ? ` and ${more} more` : ''}`
  }

  const parts = [
    ...own.length ? [`${done} ${list({ names: own })}`] : [],
    ...others.length ? [`left alone, not started by this agent: ${list({ names: others })}`] : [],
  ]

  if (parts.length) {
    console.error(`${name}: ${parts.join('; ')}`)
  }
}

function stopProcesses({ agent }: { agent?: string }): number {
  const {
    signal,
    rest,
  } = takeSignal({
    options: name === 'killall' ? [
      '-s',
      '--signal',
    ] : ['--signal'],
  })
  const searches = name === 'killall' ? killallSearches({ rest })
    : [rest.filter(arg => arg !== '-e' && arg !== '--echo')]
  const found = [...new Set(searches.flatMap(search => pgrepMatches({ search })))]
  const rows = processes()
  const sparedCallers = new Set(ancestry({
    rows,
    pid: process.pid,
  }))
  const matched = found.filter(pid => rows.has(pid) && !sparedCallers.has(pid))
  const own = agent === undefined ? [] : matched.filter(pid => startedBy({
    rows,
    pid,
  }) === agent)
  const others = matched.filter(pid => !own.includes(pid))
  const ownNames = own.length ? named({ pids: own }) : []

  for (const pid of own) {
    try {
      process.kill(
        pid,
        signal,
      )
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ESRCH') {
        throw error
      }
    }
  }

  report({
    done: 'signalled',
    own: ownNames,
    others: others.length ? named({ pids: others }) : [],
  })

  return own.length ? 0 : NO_MATCH
}

function stopSessions({ agent }: { agent?: string }): number {
  const listed = read({
    command: real,
    args: [
      'list-sessions',
      '-F',
      '#{session_id} #{@othrys-agent} #{session_name}',
    ],
  })

  if (listed.status !== 0) {
    throw new Refused(listed.stderr.trim())
  }

  const sessions = listed.stdout.trim().split('\n')
    .map(line => {
      const [
        id = '',
        mark,
        ...words
      ] = line.split(' ')

      return {
        id,
        own: mark === agent,
        name: words.join(' '),
      }
    })
  const own = sessions.filter(session => session.own)
  const others = sessions.filter(session => !session.own)

  const tmux = ({ args }: { args: string[] }) => read({
    command: real,
    args,
  }).status === 0

  const stayed = own.filter(({ id }) => !tmux({
    args: [
      'kill-session',
      '-t',
      id,
    ],
  }) && tmux({
    args: [
      'has-session',
      '-t',
      id,
    ],
  }))

  report({
    done: 'ended',
    own: own.filter(session => !stayed.includes(session)).map(session => session.name),
    others: others.map(session => session.name),
  })

  if (stayed.length) {
    throw new Refused(`could not end ${stayed.map(session => session.name).join(', ')}`)
  }

  return 0
}

function run(): number {
  if (!process.env.OTHRYS_AGENT) {
    return spawnSync(
      real,
      args,
      { stdio: 'inherit' },
    ).status ?? FAILED
  }

  // A pane that no agent's session holds has started nothing, so nothing is stopped from there.
  const agent = process.env.TMUX ? startedBy({
    rows: processes(),
    pid: process.pid,
  }) : process.env.OTHRYS_AGENT

  return name === 'tmux' ? stopSessions({ agent }) : stopProcesses({ agent })
}

try {
  process.exitCode = run()
} catch (error) {
  if (!(error instanceof Refused)) {
    throw error
  }

  console.error(`${name}: ${error.message}`)
  process.exitCode = FAILED
}
