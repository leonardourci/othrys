import { Chip } from '#web-shared/ui/chip.tsx'

export function ChoiceChip({
  label,
  remove,
}: {
  label: string
  remove?(): void
}) {
  const removal = remove ? {
    label: `Remove choice ${label}`,
    run: remove,
  } : undefined

  return (
    <Chip
      data-kind="choice"
      className="h-auto min-h-chip align-middle"
      onMouseDown={event => {
        if (remove) {
          event.preventDefault()
        }
      }}
      remove={removal}
    >
      <span data-choice-label className="min-w-0 break-words whitespace-normal">{label}</span>
    </Chip>
  )
}
