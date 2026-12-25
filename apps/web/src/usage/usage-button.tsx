import { useAnyMachineHot } from '#web-machines/hot-machines.ts'
import { IconButton } from '#web-shared/ui/icon-button.tsx'
import { openUsage } from './usage-open.ts'

export function UsageButton() {
  const hot = useAnyMachineHot()

  return (
    <IconButton
      className={hot ? 'text-red' : ''}
      label={hot ? 'Usage, a machine is slowing down because of heat' : 'Usage'}
      icon={hot ? 'temperature' : 'quota'}
      onClick={() => openUsage()}
    />
  )
}
