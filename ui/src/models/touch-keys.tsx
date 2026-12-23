import { ICON_SIZE } from '#web-shared/icons.tsx'
import { IconButton } from '#web-shared/ui/icon-button.tsx'

// Enter and Esc do this on a keyboard; a touch screen gets a small check and x instead.
export function TouchKeys({
  save,
  cancel,
}: {
  save(): void
  cancel(): void
}) {
  return (
    <span className="touch-keys inline-flex shrink-0 gap-0.5">
      <IconButton
        size="small"
        icon="check"
        iconSize={ICON_SIZE.inline}
        label="Save"
        onClick={save}
      />
      <IconButton
        size="small"
        icon="close"
        iconSize={ICON_SIZE.inline}
        label="Cancel"
        onClick={cancel}
      />
    </span>
  )
}
