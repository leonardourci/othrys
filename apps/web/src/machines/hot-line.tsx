import type { MachineReading } from '#machines/model.ts'
import { ICON_SIZE, Icon } from '#web-shared/icons.tsx'
import { clock } from '#web-shared/time.ts'

export function HotLine({ reading }: { reading: MachineReading }) {
  const since = reading.heat.hotSince

  return (
    <span className="machine-hot-line col-span-full flex items-center gap-1 text-red">
      <Icon name="temperature" size={ICON_SIZE.toolbar} />
      Slowing down because of heat{since === null ? '' : ` since ${clock({ at: since })}`}
    </span>
  )
}
