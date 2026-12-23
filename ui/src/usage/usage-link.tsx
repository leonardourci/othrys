import { Button } from '#web-shared/ui/controls.tsx'
import { ICON_SIZE, Icon } from '#web-shared/icons.tsx'
import { openUsage } from './usage-open.ts'

export function UsageLink() {
  return (
    <Button className="usage-link self-end" onClick={openUsage}>
      <Icon name="quota" size={ICON_SIZE.inline} />Usage
    </Button>
  )
}
