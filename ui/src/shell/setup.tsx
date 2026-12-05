import { useEffect, useState } from 'react'
import type { Command } from '#web-app/connection.ts'
import type { SetupItem } from '#setup/check.ts'
import { Dialog } from '#web-shared/ui/dialog.tsx'
import { Button } from '#web-shared/ui/controls.tsx'
import { RichText } from '#web-shared/ui/rich-text.tsx'

export function DesktopSetup({
  command,
  close,
}: {
  command: Command
  close(): void
}) {
  const [
    items,
    setItems,
  ] = useState<SetupItem[]>()
  const [
    error,
    setError,
  ] = useState('')

  async function refresh() {
    setError('')

    try {
      const result = await command({
        name: 'setup',
        args: ['check'],
      })
      setItems((result.missing ?? []) as SetupItem[])
    } catch (failure) {
      setError((failure as Error).message)
    }
  }

  useEffect(
    () => {
      void refresh()
    },
    [],
  )

  return (
    <Dialog
      title="Set up Othrys"
      close={close}
      actions={(
        <Button
          onClick={() => {
            void refresh()
          }}
        >Check again
        </Button>
      )}
    >
      <div className="flex flex-col gap-4 p-4 text-ui">
        <p>
          Othrys runs in the background. Close this window and keep using the othrys command.
        </p>
        {error && <p role="alert">{error}</p>}
        {!items && !error && <p>Checking your installation…</p>}
        {items?.length === 0 && <p>Your installation is ready.</p>}
        {items?.map(item => (
          <div key={item.name} className="flex flex-col gap-1">
            <strong>{item.name}</strong>
            <p>{item.missing}</p>
            <RichText text={item.fix} />
          </div>
        ))}
        <RichText
          text={'Tailscale is optional. To use Othrys from your phone or another computer, '
            + 'ask Titan to run /othrys-set-up-remote-access.'}
        />
        <p>Add ~/.local/bin to your shell’s PATH to use othrys in a terminal.</p>
        <Button onClick={close}>Open Othrys</Button>
      </div>
    </Dialog>
  )
}
