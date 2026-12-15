import type { ReactNode } from 'react'
import { Button } from './controls.tsx'
import { Dialog } from './dialog.tsx'

export function ConfirmDialog({
  title,
  confirm,
  keep = 'Keep',
  onConfirm,
  close,
  children,
}: {
  title: string
  confirm: string
  keep?: string
  onConfirm(): void
  close(): void
  children: ReactNode
}) {
  return (
    <Dialog title={title} close={close}>
      <div className="dialog-body flex flex-col gap-3 px-4 pt-2 pb-3.5 text-ui">
        <p>{children}</p>
        <div className="flex justify-end gap-2">
          <Button onClick={close}>{keep}</Button>
          <Button
            variant="primary"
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
