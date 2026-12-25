import { log } from '#diagnostics/diagnostics.ts'
import type { Meta } from '#cli/command-meta.ts'
import { readSettings, saveSettings } from '#settings/store.ts'
import { tailnetStatus, type TailnetStatus } from '#setup/tailscale.ts'
import { TitanError } from '#store/errors.ts'
import { CHART_POINTS, machinesIn, RANGE_MS, TAILNET_NAME, VITALS_PORT, type FoundMachine, type Machine, type MachineHistory, type MachineReading, type RanAnswer } from './model.ts'
import { isSlowed, noteHeat } from './heat.ts'
import { lastAnswers } from './last-answers.ts'
import { installProgram as installOwnProgram, machineProgram } from './program.ts'
import { ranOn } from './ran.ts'
import { installRemotely, joinAwaited, joinWhenAwaited, remoteInstall } from './remote-installs.ts'
import { tellRuns, tellRunsOfBefore } from './tell-runs.ts'
import { askHistory, askNow, saveName } from './vitals.ts'

const VITALS_SYSTEM_NAMES: Partial<Record<string, string>> = {
  linux: 'Linux',
  macOS: 'macOS',
  windows: 'Windows',
}

const AFTER_SILENCE_MS = 5 * 60_000

const knownMachines = () => machinesIn({ settings: readSettings().settings.machines })

function knownMachine({ address }: { address: string }): Machine {
  const machine = knownMachines().find(known => known.address === address)

  if (!machine) {
    throw new TitanError({
      message: `no machine at ${address}`,
      code: 'NOT_FOUND',
      help: ['Run `othrys machines` for the address of each machine'],
    })
  }

  return machine
}

const answered = new Map<string, boolean>()
const quietUntil = new Map<string, number>()

function noteAnswer({
  machine,
  error,
}: {
  machine: Machine
  error?: unknown
}): void {
  const before = answered.get(machine.address)
  const now = error === undefined
  answered.set(
    machine.address,
    now,
  )

  if (before === undefined || before === now) {
    return
  }

  const line = {
    operation: 'machines.answer',
    name: machine.reach,
  }

  if (now) {
    log({
      ...line,
      status: 'back',
    })
  } else {
    log({
      ...line,
      level: 'warn',
      status: 'away',
      error,
    })
  }
}

const lastReading = lastAnswers<MachineReading>()
const lastHistory = lastAnswers<MachineHistory>()

async function askReading({ machine }: { machine: Machine }): Promise<MachineReading> {
  try {
    const reading = await askNow({ address: machine.address })
    noteAnswer({ machine })

    if (machine.reach === 'here') {
      tellRuns()
    }

    quietUntil.delete(machine.address)
    noteHeat({
      machine,
      reading,
    })

    return reading
  } catch (error) {
    noteAnswer({
      machine,
      error,
    })
    quietUntil.set(
      machine.address,
      Date.now() + AFTER_SILENCE_MS,
    )
    noteHeat({ machine })

    throw error
  }
}

interface Recent {
  ms: number
  to: string
  points: number
}

const recentHistory = ({
  address,
  recent: {
    ms,
    to,
    points,
  },
}: {
  address: string
  recent: Recent
}) => lastHistory({
  key: `${address} ${ms} ${points}`,
  read: () => askHistory({
    address,
    from: new Date(Date.parse(to) - ms).toISOString(),
    to,
    points,
  }),
})

async function readMachine({
  machine: known,
  recent,
}: {
  machine: Machine
  recent?: Recent
}): Promise<Machine> {
  const program = known.reach === 'here' ? machineProgram() : undefined
  const machine: Machine = program ? {
    ...known,
    program,
  } : known
  const [
    reading,
    history,
  ] = await Promise.all([
    lastReading({
      key: machine.address,
      read: () => askReading({ machine }),
    }),
    recent && recentHistory({
      address: machine.address,
      recent,
    }),
  ])
  const notYet = ({
    value,
    failed,
  }: {
    value?: unknown
    failed: boolean
  }) => value === undefined && !failed
  const asking = notYet(reading) || (history !== undefined && notYet(history))

  return {
    ...machine,
    ...(asking ? { asking: true } : {}),
    ...(reading.value && !reading.failed ? { reading: reading.value } : {}),
    ...(history?.value ? { history: history.value } : {}),
  }
}

export const readMachines = ({
  address,
  recent,
}: {
  address?: string
  recent?: Recent
}): Promise<Machine[]> =>
  Promise.all((address === undefined ? knownMachines() : [knownMachine({ address })])
    .map(machine => readMachine({
      machine,
      recent,
    })))

export const hotMachines = (): string[] => knownMachines().map(machine => machine.address)
  .filter(address => isSlowed({ address }))

function machinesToAsk(): Machine[] {
  const now = Date.now()

  return knownMachines().filter(machine => {
    const missing = machine.reach === 'here' && machineProgram()?.installed === false
    const quiet = now < (quietUntil.get(machine.address) ?? 0)

    return !quiet && (!missing || isSlowed(machine))
  })
}

export async function checkHeat(): Promise<void> {
  await Promise.all([
    joinAwaited(),
    ...machinesToAsk().map(machine => readMachine({ machine })),
  ])
}

export async function readChartsAhead(): Promise<void> {
  for (const { address } of machinesToAsk()) {
    for (const ms of Object.values(RANGE_MS)) {
      for (const points of Object.values(CHART_POINTS)) {
        await recentHistory({
          address,
          recent: {
            ms,
            to: new Date().toISOString(),
            points,
          },
        })
      }
    }
  }
}

export const machineHistory = ({
  address,
  ...span
}: {
  address: string
  from: string
  to?: string
  points: number
}): Promise<MachineHistory> => askHistory({
  address: knownMachine({ address }).address,
  ...span,
})

export const ranOnMachine = ({
  address,
  ...span
}: {
  address: string
  from: string
  to: string
  parts?: number
  most?: number
}): Promise<RanAnswer> => ranOn({
  machine: knownMachine({ address }),
  ...span,
})

export const renameMachine = ({
  address,
  name,
}: {
  address: string
  name: string
}): Promise<Pick<MachineReading, 'name' | 'computer'>> => saveName({
  address: knownMachine({ address }).address,
  name,
})

export { removeProgram, updateProgram } from './program.ts'
export { tellRunsOfBefore } from './tell-runs.ts'
export { onHeatChange } from './heat.ts'
export { unreadHeatLines } from './heat-lines.ts'

export async function installProgram(): Promise<void> {
  await installOwnProgram()
  void tellRunsOfBefore()
}

const notThere = () => undefined

interface OwnComputer {
  host: string
  address: string
  system: string
  online: boolean
}

async function ownComputers(): Promise<{
  tailscale: TailnetStatus['state']
  computers: OwnComputer[]
}> {
  const tailnet = await tailnetStatus()

  if (tailnet.state !== 'running') {
    return {
      tailscale: tailnet.state,
      computers: [],
    }
  }

  const {
    Self: self,
    Peer: peers,
  } = tailnet.status
  const mine = Object.values(peers ?? {}).filter(peer => peer.UserID === self?.UserID
    && peer.DNSName && VITALS_SYSTEM_NAMES[peer.OS ?? ''])

  return {
    tailscale: tailnet.state,
    computers: mine.map(peer => {
      const host = peer.DNSName!.replace(
        /\.$/,
        '',
      )

      return {
        host,
        address: `https://${host}:${VITALS_PORT}`,
        system: VITALS_SYSTEM_NAMES[peer.OS!]!,
        online: peer.Online === true,
      }
    }),
  }
}

export async function findMachines(): Promise<{
  tailscale: TailnetStatus['state']
  found: FoundMachine[]
}> {
  const {
    tailscale,
    computers,
  } = await ownComputers()

  return {
    tailscale,
    found: await Promise.all(computers.map(async ({
      host,
      address,
      system,
      online,
    }): Promise<FoundMachine> => {
      const reading = online ? await askNow({ address }).catch(notThere) : undefined

      if (reading) {
        await joinWhenAwaited({ address })
      }

      const install = remoteInstall({ address })

      return {
        name: host.split('.')[0]!,
        address,
        system,
        online,
        added: knownMachines().some(machine => machine.address === address),
        ...(reading ? { reading } : {}),
        ...(install ? { install } : {}),
      }
    })),
  }
}

export async function installOn({
  address,
  user,
  titanId,
  meta,
}: {
  address: string
  user?: string
  titanId: string
  meta: Meta
}) {
  const { computers } = await ownComputers()
  const computer = computers.find(own => own.address === address)

  if (!computer) {
    throw new TitanError({
      message: `${address} is not one of your computers on Tailscale`,
      code: 'NOT_FOUND',
      help: ['Run `othrys machines --find` for their addresses'],
    })
  }

  return installRemotely({
    address,
    host: computer.host,
    windows: computer.system === VITALS_SYSTEM_NAMES.windows,
    user,
    add: () => addMachine({
      text: address,
      titanId,
      meta,
    }),
  })
}

function addressOf({ text }: { text: string }): string {
  const typed = text.trim()
  const hasScheme = /^https?:\/\//.test(typed)
  const scheme = typed.split(/[:/]/)[0]!.endsWith(TAILNET_NAME) ? 'https' : 'http'
  const url = URL.parse(hasScheme ? typed : `${scheme}://${typed}`)

  if (!url) {
    throw new TitanError({
      message: `${typed} is not an address`,
      code: 'VALIDATION_ERROR',
      help: [`Write it like 192.168.0.20:${VITALS_PORT}`],
    })
  }

  if (!hasScheme && !url.port) {
    url.port = String(VITALS_PORT)
  }

  return url.origin
}

export async function addMachine({
  text,
  titanId,
  meta,
}: {
  text: string
  titanId: string
  meta: Meta
}): Promise<{
  machine: Machine
  changed: boolean
}> {
  const address = addressOf({ text })
  const {
    settings,
    revision,
  } = readSettings()
  const known = knownMachines().find(machine => machine.address === address)

  if (known) {
    return {
      machine: await readMachine({ machine: known }),
      changed: false,
    }
  }

  const machines = {
    ...settings.machines,
    others: [
      ...settings.machines.others,
      address,
    ],
  }
  const reading = await askNow({ address })
  await saveSettings({
    titanId,
    patch: { machines },
    meta: {
      ...meta,
      ifRevision: revision,
    },
  })

  return {
    machine: {
      ...knownMachine({ address }),
      reading,
    },
    changed: true,
  }
}
