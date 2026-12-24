export interface MachinesSettings {
  here: string
  others: string[]
}

export const DEFAULT_MACHINES: MachinesSettings = {
  here: '',
  others: [],
}

export interface Space {
  totalBytes: number
  usedBytes: number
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
  disk: Space | null
}

export interface Machine {
  address: string
  reach: 'here' | 'tailscale' | 'address'
  // Missing while othrys-vitals does not answer there.
  reading?: MachineReading
}

export interface FoundMachine {
  name: string
  address: string
  system: string
  online: boolean
  added: boolean
  reading?: MachineReading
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
  // A time nobody watched has no point.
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
