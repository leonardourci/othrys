import { receiveValue, useReceivedValue } from '#web-shared/cached-list.ts'

const HOT_MACHINES = 'hot-machines'

export const receiveHotMachines = ({ addresses }: { addresses: string[] }) => receiveValue({
  key: HOT_MACHINES,
  value: addresses,
})

export function useAnyMachineHot(): boolean {
  const addresses = useReceivedValue<string[]>({ key: HOT_MACHINES })

  return !!addresses?.length
}
