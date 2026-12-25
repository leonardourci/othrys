import { background } from '#core/background.ts'
import { writeHeatLines } from './heat-lines.ts'
import type { Machine, MachineReading } from './model.ts'

const hotSince = new Map<string, string>()
const listeners = new Set<() => void>()

export const isSlowed = ({ address }: { address: string }) => hotSince.has(address)

export function onHeatChange({ changed }: { changed(): void }): () => void {
  listeners.add(changed)

  return () => listeners.delete(changed)
}

export function noteHeat({
  machine,
  reading,
}: {
  machine: Machine
  reading?: MachineReading
}): void {
  const before = hotSince.get(machine.address)

  if (reading?.heat.state !== 'hot') {
    if (hotSince.delete(machine.address)) {
      listeners.forEach(changed => changed())
    }

    return
  }

  const since = reading.heat.hotSince ?? before ?? reading.at
  hotSince.set(
    machine.address,
    since,
  )

  if (before === undefined) {
    listeners.forEach(changed => changed())
  }

  if (machine.reach === 'here' && since !== before) {
    background({
      name: 'heat lines',
      run: () => writeHeatLines({
        machine,
        reading,
        since,
      }),
    })
  }
}
