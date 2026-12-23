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
  children,
}: {
  title: string
  confirm: string
  cancel?: string
  onConfirm(): void
  close(): void
  focusConfirm?: boolean
  children: ReactNode
}) {
  const confirmButton = useRef<HTMLButtonElement>(null)
  useEffect(
    () => {
      if (focusConfirm) {
        confirmButton.current?.focus()
      }
    },
    [focusConfirm],
  )

  return (
    <Dialog title={title} close={close} className="max-phone:mt-auto max-phone:mb-4">
      <div className="dialog-body flex flex-col gap-3 px-4 pt-2 pb-3.5 text-ui">
        <p>{children}</p>
        <div className="flex justify-end gap-2">
          <Button onClick={close}>{cancel}</Button>
          <Button
            variant="primary"
            ref={confirmButton}
            onClick={() => {
              onConfirm()
              close()
            }}
          >{confirm}
          </Button>
        </div>
      </div>
    </Dialog>
  )
}
