import { IconButton } from '#web-shared/ui/icon-button.tsx'

export function ComposerExpand({
  tall,
  toggle,
}: {
  tall: boolean
  toggle(): void
}) {
  return (
    <IconButton
      className="composer-tall absolute top-1 right-1 z-1"
      label={tall ? 'Shrink the composer' : 'Expand the composer'}
      aria-pressed={tall}
      icon={tall ? 'compact' : 'open'}
      size="compact"
      onClick={toggle}
    />
  )
}
