import { POLIS_ICONS } from '#poleis/looks.ts'
import type { Polis } from '#poleis/poleis.service.ts'
import { useState } from 'react'
import { ColorChoices, POLIS_ICON_IDS, polisIconOf, type PolisLook } from '#web-app/polis-looks.tsx'
import { ConfirmDialog } from '#web-shared/ui/confirm-dialog.tsx'
import { Button } from '#web-shared/ui/controls.tsx'
import { Dialog } from '#web-shared/ui/dialog.tsx'
import { IconChoices } from '#web-shared/ui/icon-picker.tsx'
import { polisIconId } from '#web-shared/ui/icons/identity.ts'

export function LooksDialog({
  name,
  polis,
  change,
  remove,
  close,
}: {
  name: string
  polis: Pick<Polis, 'icon' | 'color'>
  change({ look }: { look: PolisLook }): void
  // Only a polis without Titans can go.
  remove?(): void
  close(): void
}) {
  const [
    removing,
    setRemoving,
  ] = useState(false)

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
        {remove && <Button className="-ml-2.25 self-start text-red" onClick={() => setRemoving(true)}>{`Remove ${name}`}</Button>}
      </div>
      {removing && remove && (
        <ConfirmDialog
          title={`Remove ${name}?`}
          confirm={`Remove ${name}`}
          onConfirm={remove}
          close={() => setRemoving(false)}
        >
          Its folders, accounts and memory file stay on this computer.
        </ConfirmDialog>
      )}
    </Dialog>
  )
}
