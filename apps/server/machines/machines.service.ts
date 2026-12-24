import { log } from '#core/diagnostics.ts'
import type { Meta } from '#core/command-meta.ts'
import { readSettings, saveSettings } from '#settings/store.ts'
import { tailnetStatus, type TailnetStatus } from '#setup/tailscale.ts'
import { TitanError } from '#store/errors.ts'
import type { FoundMachine, Machine, MachineHistory, MachineReading } from './model.ts'
import { askHistory, askNow, saveName } from './vitals.ts'

const VITALS_PORT = 4748
const HERE = `http://127.0.0.1:${VITALS_PORT}`
const TAILNET_NAME = '.ts.net'
const RUNS_VITALS = [
  'linux',
  'macOS',
  'windows',
]

const reachOf = ({ address }: { address: string }): Machine['reach'] =>
  URL.parse(address)?.hostname.endsWith(TAILNET_NAME) ? 'tailscale' : 'address'

function knownMachines(): Machine[] {
  const {
    here,
    others,
  } = readSettings().settings.machines

  return [
    {
      address: here || HERE,
      reach: 'here',
    },
    ...others.map(address => ({
      address,
      reach: reachOf({ address }),
    })),
  ]
}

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

async function readMachine({ machine }: { machine: Machine }): Promise<Machine> {
  try {
    const reading = await askNow({ address: machine.address })
    noteAnswer({ machine })

    return {
      ...machine,
      reading,
    }
  } catch (error) {
    noteAnswer({
      machine,
      error,
    })

    return machine
  }
}

export const readMachines = ({ address }: { address?: string }): Promise<Machine[]> =>
  Promise.all((address === undefined ? knownMachines() : [knownMachine({ address })])
    .map(machine => readMachine({ machine })))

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

const notThere = () => undefined

export async function findMachines(): Promise<{
  tailscale: TailnetStatus['state']
  found: FoundMachine[]
}> {
  const tailnet = await tailnetStatus()

  if (tailnet.state !== 'running') {
    return {
      tailscale: tailnet.state,
      found: [],
    }
  }

  const {
    Self: self,
    Peer: peers,
  } = tailnet.status
  const mine = Object.values(peers ?? {}).filter(peer => peer.UserID === self?.UserID
    && peer.DNSName && RUNS_VITALS.includes(peer.OS ?? ''))
  const known = knownMachines().map(machine => machine.address)

  return {
    tailscale: tailnet.state,
    found: await Promise.all(mine.map(async (peer): Promise<FoundMachine> => {
      const host = peer.DNSName!.replace(
        /\.$/,
        '',
      )
      const address = `https://${host}:${VITALS_PORT}`
      const online = peer.Online === true
      const reading = online ? await askNow({ address }).catch(notThere) : undefined

      return {
        name: host.split('.')[0]!,
        address,
        system: peer.OS!,
        online,
        added: known.includes(address),
        ...(reading ? { reading } : {}),
      }
    })),
  }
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

  const machine: Machine = {
    address,
    reach: reachOf({ address }),
    reading: await askNow({ address }),
  }
  await saveSettings({
    titanId,
    patch: {
      machines: {
        ...settings.machines,
        others: [
          ...settings.machines.others,
          address,
        ],
      },
    },
    meta: {
      ...meta,
      ifRevision: revision,
    },
  })

  return {
    machine,
    changed: true,
  }
}
