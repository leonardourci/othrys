import type { Machine, MachineReading } from '#machines/model.ts'

const BYTES_PER_GIB = 1024 ** 3
const BYTES_PER_GB = 1000 ** 3

// Memory is counted in units of 1024 and disks in units of 1000, as computers show them.
export const memoryGb = ({ bytes }: { bytes: number }) => bytes / BYTES_PER_GIB
export const diskGb = ({ bytes }: { bytes: number }) => bytes / BYTES_PER_GB

export const machineName = ({
  address,
  reading,
}: Pick<Machine, 'address' | 'reading'>) => reading?.name ?? reading?.computer ?? URL.parse(address)?.hostname ?? address

export function reachText({
  address,
  reach,
}: Pick<Machine, 'address' | 'reach'>): string {
  if (reach === 'here') {
    return 'this machine'
  }

  return reach === 'tailscale' ? 'over Tailscale' : `at ${URL.parse(address)?.host ?? address}`
}

export const isHot = ({ reading }: { reading?: MachineReading }) => reading?.heat.state === 'hot'

const LINUX = /^Linux \((.+)\)$/
const MACOS = /^macOS [\d.]+/

// "Linux (Ubuntu 24.04)" and "macOS 26.6.2 Tahoe", as short as the line below a name needs them.
export const systemText = ({ system }: { system: string }) =>
  LINUX.exec(system)?.[1] ?? MACOS.exec(system)?.[0] ?? system
