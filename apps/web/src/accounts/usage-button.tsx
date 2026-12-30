import { useAnyMachineHot } from '#web-machines/hot-machines.ts'
import { activateDisclosure } from '#web-shared/ui/disclosure.ts'
import { IconButton } from '#web-shared/ui/icon-button.tsx'
import { closeUsage, openUsage, useUsageOpen } from './usage-open.ts'

export function UsageButton() {
  const hot = useAnyMachineHot()
  const { open } = useUsageOpen()

  return (
    <IconButton
      className={hot ? 'text-red' : ''}
      label={hot ? 'Usage, a machine is slowing down because of heat' : 'Usage'}
      icon={hot ? 'temperature' : 'quota'}
      aria-expanded={open}
      onClick={() => activateDisclosure({
        open,
        show: openUsage,
        hide: closeUsage,
      })}
    />
  )
}
