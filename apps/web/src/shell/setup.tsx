import { useEffect, useRef, useState } from 'react'
import type { Command } from '#web-connection/connection.ts'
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
  const [
    checking,
    setChecking,
  ] = useState(true)
  const pending = useRef(false)

  async function refresh() {
    if (pending.current) {
      return
    }

    pending.current = true
    setChecking(true)
    setError('')
    setItems(undefined)

    try {
      const result = await command({
        name: 'setup',
        args: ['check'],
      })
      setItems((result.missing ?? []) as SetupItem[])
    } catch (failure) {
      setError((failure as Error).message)
    } finally {
      pending.current = false
      setChecking(false)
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
          disabled={checking}
          onClick={() => {
            void refresh()
          }}
        >Check again
        </Button>
      )}
    >
      <div className="flex flex-col gap-4 p-4 text-ui">
        {error && <p role="alert">{error}</p>}
        {checking && <p>Checking your installation…</p>}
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
        <RichText text="If the desktop app installed your command, add `~/.local/bin` to your shell’s PATH." />
        <Button onClick={close}>Open Othrys</Button>
      </div>
    </Dialog>
  )
}
