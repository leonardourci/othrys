import { useEffect, useRef, type ReactNode } from 'react'
import { Button } from './controls.tsx'
import { Dialog } from './dialog.tsx'

export function ConfirmDialog({
  title,
  confirm,
  cancel = 'Keep',
  onConfirm,
  close,
  focusConfirm = false,
  closeOnConfirm = true,
  busy = false,
  confirmDisabled = false,
  children,
}: {
  title: string
  confirm: string
  cancel?: string
  onConfirm(): void
  close(): void
  focusConfirm?: boolean
  closeOnConfirm?: boolean
  busy?: boolean
  confirmDisabled?: boolean
  children: ReactNode
}) {
  const cancelButton = useRef<HTMLButtonElement>(null)
  const confirmButton = useRef<HTMLButtonElement>(null)
  useEffect(
    () => {
      const first = focusConfirm ? confirmButton : cancelButton
      first.current?.focus()
    },
    [focusConfirm],
  )

  return (
    <Dialog title={title} close={close} className="max-phone:mt-auto max-phone:mb-4">
      <div className="dialog-body flex flex-col gap-3 px-4 pt-2 pb-3.5 text-ui">
        <div className="flex flex-col gap-2">{children}</div>
        <div className="flex justify-end gap-2">
          <Button ref={cancelButton} disabled={busy} onClick={close}>{cancel}</Button>
          <Button
            variant="primary"
            ref={confirmButton}
            disabled={busy || confirmDisabled}
            onClick={() => {
              onConfirm()

              if (closeOnConfirm) {
                close()
              }
            }}
          >{confirm}
          </Button>
        </div>
      </div>
    </Dialog>
  )
}
