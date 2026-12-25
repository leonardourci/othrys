import { setTimeout as sleep } from 'node:timers/promises'
import { log } from '#core/diagnostics.ts'
import type { Meta } from '#core/command-meta.ts'
import { readHomeServer } from '#core/server-state.ts'
import { readSettings, saveSettings } from '#settings/store.ts'
import { remoteAccess, tailnetStatus, type TailnetStatus } from '#setup/tailscale.ts'
import { TitanError } from '#store/errors.ts'
import { machinesIn, TAILNET_NAME, VITALS_PORT, type FoundMachine, type Machine, type MachineHistory, type MachineReading, type RanRow, type RemoteInstall } from './model.ts'
import { isSlowed, noteHeat } from './heat.ts'
import { installOverSsh } from './over-ssh.ts'
import { installProgram as installOwnProgram, machineProgram } from './program.ts'
import { ranOn } from './ran.ts'
import { tellRuns, tellRunsOfBefore } from './tell-runs.ts'
import { askHistory, askNow, saveName } from './vitals.ts'

const VITALS_SYSTEM_NAMES: Partial<Record<string, string>> = {
  linux: 'Linux',
  macOS: 'macOS',
  windows: 'Windows',
}

const AFTER_SILENCE_MS = 5 * 60_000
const ANSWERS_WITHIN_MS = 20_000
const ASK_AGAIN_MS = 500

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
    tellRuns()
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

async function readMachine({ machine: known }: { machine: Machine }): Promise<Machine> {
  const program = known.reach === 'here' ? machineProgram() : undefined
  const machine: Machine = program ? {
    ...known,
    program,
  } : known

  try {
    const reading = await askNow({ address: machine.address })
    noteAnswer({ machine })
    quietUntil.delete(machine.address)
    noteHeat({
      machine,
      reading,
    })

    return {
      ...machine,
      reading,
    }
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

    return machine
  }
}

export const readMachines = ({ address }: { address?: string }): Promise<Machine[]> =>
  Promise.all((address === undefined ? knownMachines() : [knownMachine({ address })])
    .map(machine => readMachine({ machine })))

export const hotMachines = (): string[] => knownMachines().map(machine => machine.address)
  .filter(address => isSlowed({ address }))

export async function checkHeat(): Promise<void> {
  const now = Date.now()
  const due = knownMachines().filter(machine => {
    const missing = machine.reach === 'here' && machineProgram()?.installed === false
    const quiet = now < (quietUntil.get(machine.address) ?? 0)

    return !quiet && (!missing || isSlowed(machine))
  })

  await Promise.all([
    joinAwaited(),
    ...due.map(machine => readMachine({ machine })),
  ])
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
}): Promise<RanRow[]> => ranOn({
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
  tellRunsOfBefore()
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

      const install = installs.get(address)?.state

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

const installs = new Map<string, {
  state: RemoteInstall
  add(): Promise<unknown>
}>()

async function joinWhenAwaited({ address }: { address: string }): Promise<void> {
  const awaited = installs.get(address)

  if (!awaited?.state.line) {
    return
  }

  try {
    await awaited.add()
    installs.delete(address)
  } catch {
    // Nobody pasted the line there yet; the next look asks again.
  }
}

const joinAwaited = () => Promise.all([...installs.keys()]
  .map(address => joinWhenAwaited({ address })))

async function pastedLine({ windows }: { windows: boolean }): Promise<string | undefined> {
  const server = await readHomeServer()
  const link = server ? (await remoteAccess({ port: server.port })).link : undefined

  if (!link) {
    return undefined
  }

  return windows ? `irm ${link}vitals | iex` : `curl -fsS ${link}vitals | sh`
}

async function addOnceItAnswers({ add }: { add(): Promise<unknown> }): Promise<void> {
  const until = Date.now() + ANSWERS_WITHIN_MS

  for (;;) {
    try {
      await add()

      return
    } catch (error) {
      if (Date.now() > until) {
        throw error
      }

      await sleep(ASK_AGAIN_MS)
    }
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
}): Promise<{
  installed: boolean
  asksUser?: boolean
  line?: string
}> {
  const { computers } = await ownComputers()
  const computer = computers.find(own => own.address === address)

  if (!computer) {
    throw new TitanError({
      message: `${address} is not one of your computers on Tailscale`,
      code: 'NOT_FOUND',
      help: ['Run `othrys machines --find` for their addresses'],
    })
  }

  if (installs.get(address)?.state.step) {
    throw new TitanError({
      message: `othrys-vitals is being installed on ${computer.host}`,
      code: 'CONFLICT',
    })
  }

  const add = () => addMachine({
    text: address,
    titanId,
    meta,
  })
  const show = ({ state }: { state: RemoteInstall }) => installs.set(
    address,
    {
      state,
      add,
    },
  )
  const windows = computer.system === VITALS_SYSTEM_NAMES.windows
  show({ state: { step: 'copy' } })

  try {
    const refusal = await installOverSsh({
      host: computer.host,
      user,
      windows,
      onStep: ({ step }) => show({ state: { step } }),
    })

    if (!refusal) {
      show({ state: { step: 'share' } })
      await addOnceItAnswers({ add })
      installs.delete(address)

      return { installed: true }
    }

    const line = await pastedLine({ windows })
    const asksUser = refusal === 'user'

    if (!line && !asksUser) {
      throw new TitanError({
        message: `${computer.host} lets nobody in over ssh, and this Othrys has no address on Tailscale to fetch othrys-vitals from`,
        code: 'MACHINE_UNREACHABLE',
        help: ['Run `othrys setup remote` to see what is missing'],
      })
    }

    const state = {
      asksUser,
      line,
    }
    show({ state })

    return {
      installed: false,
      ...state,
    }
  } catch (error) {
    show({ state: { problem: error instanceof Error ? error.message : String(error) } })

    throw error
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
