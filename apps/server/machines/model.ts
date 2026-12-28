export interface MachinesSettings {
  here: string
  others: string[]
}

export const DEFAULT_MACHINES: MachinesSettings = {
  here: '',
  others: [],
}

export const VITALS_PORT = 4748

const HOUR_MS = 60 * 60_000

export const RANGE_MS = {
  hour: HOUR_MS,
  sixHours: 6 * HOUR_MS,
  day: 24 * HOUR_MS,
  month: 30 * 24 * HOUR_MS,
}
export const CHART_POINTS = {
  list: 75,
  page: 300,
}
export const TAILNET_NAME = '.ts.net'
const HERE = `http://127.0.0.1:${VITALS_PORT}`

export interface Space {
  totalBytes: number
  usedBytes: number
}

export interface Disk extends Space {
  nearlyFullSince: string | null
}

export interface MachineReading {
  version: string
  at: string
  name: string | null
  computer: string | null
  system: string | null
  cores: {
    total: number
    inUse: number
    unit: 'cores' | 'threads'
  }
  heat: {
    celsius: number | null
    limitCelsius: number | null
    state: 'normal' | 'warm' | 'hot' | null
    hotSince: string | null
  }
  memory: Space | null
  disk: Disk | null
  battery?: {
    percent: number
    pluggedIn: boolean
  } | null
}

export interface MachineProgram {
  installed: boolean
  offered: boolean
}

export interface Machine {
  address: string
  reach: 'here' | 'tailscale' | 'address'
  program?: MachineProgram
  asking?: true
  reading?: MachineReading
  history?: MachineHistory
}

const reachOf = ({ address }: { address: string }): Machine['reach'] =>
  URL.parse(address)?.hostname.endsWith(TAILNET_NAME) ? 'tailscale' : 'address'

export const machineName = ({
  address,
  reading,
}: Pick<Machine, 'address' | 'reading'>) => reading?.name ?? reading?.computer
  ?? URL.parse(address)?.hostname ?? address

export const machinesIn = ({ settings }: { settings: MachinesSettings }): Machine[] => [
  {
    address: settings.here || HERE,
    reach: 'here',
  },
  ...settings.others.map(address => ({
    address,
    reach: reachOf({ address }),
  })),
]

export type RemoteStep = 'copy' | 'check' | 'start' | 'share'

export interface RemoteInstall {
  step?: RemoteStep
  asksUser?: boolean
  line?: string
  problem?: string
}

export interface FoundMachine {
  name: string
  address: string
  system: string
  online: boolean
  added: boolean
  reading?: MachineReading
  install?: RemoteInstall
}

export interface HistoryPoint {
  at: string
  minutes: number
  cores: {
    total: number
    inUse: number
    most: number
  }
  heat: {
    celsius: number | null
    mostCelsius: number | null
    hotMinutes: number | null
  }
  memory: Space | null
}

export interface MachineHistory {
  from: string
  to: string
  points: HistoryPoint[]
  hottest: {
    at: string
    celsius: number
  } | null
  hot: {
    times: number
    minutes: number
    first: string | null
  }
  since: string | null
}

export interface RanRow {
  id: string
  title: string
  opens?: {
    titan: string
    task?: string
  }
  ms: number
  spans: {
    from: string
    to: string
  }[]
}

export interface RanAnswer {
  ran: RanRow[]
  total: number
  running?: {
    all: number[]
    tasks: number[]
  }
}
