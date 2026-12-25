import type { Disk } from '#machines/model.ts'
import { ICON_SIZE, Icon } from '#web-shared/icons.tsx'
import { sinceText } from './ranges.ts'
import { diskGb } from './readings.ts'

export function DiskLine({
  disk: {
    totalBytes,
    usedBytes,
  },
  since,
}: {
  disk: Disk
  since: string
}) {
  const free = Math.round(diskGb({ bytes: totalBytes - usedBytes }))

  return (
    <span className="machine-disk-line col-span-full flex items-center gap-1 text-gold">
      <Icon name="disk" size={ICON_SIZE.toolbar} />
      Disk nearly full since {sinceText({ at: since })} · {free} GB free
    </span>
  )
}
