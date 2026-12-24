import { POLIS_ICONS } from '#poleis/looks.ts'
import type { Polis } from '#poleis/poleis.service.ts'
import { ColorChoices, POLIS_ICON_IDS, polisIconOf, type PolisLook } from '#web-app/polis-looks.tsx'
import { Dialog } from '#web-shared/ui/dialog.tsx'
import { IconChoices } from '#web-shared/ui/icon-picker.tsx'
import { polisIconId } from '#web-shared/ui/icons/identity.ts'

export function LooksDialog({
  name,
  polis,
  change,
  close,
}: {
  name: string
  polis: Pick<Polis, 'icon' | 'color'>
  change({ look }: { look: PolisLook }): void
  close(): void
}) {
  return (
    <Dialog title={`Icon and color of ${name}`} close={close}>
      <div className="flex flex-col gap-4 p-4">
        <IconChoices
          label="Icon"
          value={polisIconId({ icon: polis.icon ?? POLIS_ICONS[0]! })}
          choices={POLIS_ICON_IDS}
          pick={({ icon }) => change({ look: { icon: polisIconOf({ id: icon }) } })}
        />
        <ColorChoices color={polis.color} pick={({ color }) => change({ look: { color } })} />
      </div>
    </Dialog>
  )
}
