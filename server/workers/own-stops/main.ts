import { spawnSync } from 'node:child_process'
import { constants } from 'node:os'
import { basename } from 'node:path'

const LISTING_BYTES = 64 * 1024 * 1024
const SHOWN = 5
const LINUX_NAME_LENGTH = 15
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

  for (let at = pid, row = rows.get(at); row; at = row.parent, row = rows.get(at)) {
    line.push(at)
  }

  return line
}

function startedBy({
  rows,
  pid,
}: {
  rows: Map<number, Row>
  pid: number
}): string[] {
  const agents: string[] = []
  let child = pid

  for (const at of ancestry({
    rows,
    pid,
  })) {
    const row = rows.get(at)!
    const agent = agentIn(row)

    if (isTmux(row)) {
      const session = paneAgent({ pane: child })

      return [
        ...agents.filter(id => id !== agent),
        ...session ? [session] : [],
      ]
    }

    if (agent) {
      agents.push(agent)
    }

    child = at
  }

  return agents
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

function killallSearch({ rest }: { rest: string[] }): string[] {
  const linux = process.platform === 'linux'
  const names: string[] = []
  const search: string[] = []
  let exact = true

  for (let index = 0; index < rest.length; index++) {
    const arg = rest[index]!

    if (arg === '-u' || arg === '--user') {
      search.push(
        '-u',
        rest[++index] ?? '',
      )
    } else if (arg === '-r' || arg === '--regexp' || arg === '-m') {
      exact = false
    } else if (linux && (arg === '-I' || arg === '--ignore-case')) {
      search.push('-i')
    } else if (!arg.startsWith('-')) {
      names.push(arg)
    }
  }

  const patterns = exact ? names.map(text => (linux ? text.slice(
    0,
    LINUX_NAME_LENGTH,
  ) : text).replace(
    /[.*+?^${}()|[\]\\]/g,
    '\\$&',
  )) : names

  return [
    ...exact ? ['-x'] : [],
    ...search,
    ...patterns.length ? [patterns.join('|')] : [],
  ]
}

function find({ search }: { search: string[] }): number[] {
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

function stopProcesses({ agent }: { agent: string }): number {
  const {
    signal,
    rest,
  } = takeSignal({
    options: name === 'killall' ? [
      '-s',
      '--signal',
    ] : ['--signal'],
  })
  const found = find({
    search: name === 'killall' ? killallSearch({ rest }) : rest.filter(arg => arg !== '-e' && arg !== '--echo'),
  })
  const rows = processes()
  const callers = new Set(ancestry({
    rows,
    pid: process.pid,
  }))
  const matched = found.filter(pid => rows.has(pid) && !callers.has(pid))
  const own = matched.filter(pid => startedBy({
    rows,
    pid,
  }).includes(agent))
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

function stopSessions({ agent }: { agent: string }): number {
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
        startedBy,
        ...words
      ] = line.split(' ')

      return {
        id,
        own: startedBy === agent,
        name: words.join(' '),
      }
    })
  const own = sessions.filter(session => session.own)
  const others = sessions.filter(session => !session.own)

  for (const { id } of own) {
    read({
      command: real,
      args: [
        'kill-session',
        '-t',
        id,
      ],
    })
  }

  report({
    done: 'ended',
    own: own.map(session => session.name),
    others: others.map(session => session.name),
  })

  return 0
}

function run(): number {
  const [agent] = process.env.TMUX ? startedBy({
    rows: processes(),
    pid: process.pid,
  }) : [process.env.OTHRYS_AGENT]

  if (!agent) {
    if (process.env.TMUX) {
      throw new Refused('could not identify the tmux session, so nothing was stopped')
    }

    return spawnSync(
      real,
      args,
      { stdio: 'inherit' },
    ).status ?? FAILED
  }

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
