import { useEffect, useState } from 'react'
import { Dialog } from '#web-shared/ui/dialog.tsx'
import { StatusNotice } from '#web-shared/ui/status-message.tsx'
import { IconButton } from '#web-shared/ui/icon-button.tsx'
import { Button } from '#web-shared/ui/controls.tsx'
import type {} from './native-surface-state.ts'

export function NativeSurface() {
  const [
    surface,
    setSurface,
  ] = useState(window.othrysNativeSurface)

  useEffect(
    () => {
      const update = () => setSurface(window.othrysNativeSurface)
      window.addEventListener(
        'othrys-native-surface',
        update,
      )
      update()

      return () => window.removeEventListener(
        'othrys-native-surface',
        update,
      )
    },
    [],
  )

  function act({ action }: { action: string }) {
    if (!surface || window.othrysNativeSurface !== surface) {
      return
    }

    window.othrysNativeSurface = null
    setSurface(null)

    if (surface.token) {
      const request = new URL('othrys://surface')
      request.searchParams.set(
        'token',
        surface.token,
      )
      request.searchParams.set(
        'action',
        action,
      )
      location.href = request.href
    }
  }

  if (!surface) {
    return null
  }

  const { action } = surface

  if (!action) {
    return (
      <StatusNotice role="status" aria-label={surface.title}>
        <span>{surface.message}</span>
        <IconButton
          icon="close"
          label="Close"
          size="small"
          onClick={() => act({ action: 'dismiss' })}
        />
      </StatusNotice>
    )
  }

  const dismissLabel = action === 'settings' ? 'Cancel' : 'Later'

  return (
    <Dialog title={surface.title} close={() => act({ action: 'dismiss' })}>
      <div className="flex flex-col gap-4 p-4 text-ui">
        <p role="status">{surface.message}</p>
        <div className="flex justify-end gap-2">
          <Button onClick={() => act({ action: 'dismiss' })}>{dismissLabel}</Button>
          <Button variant="primary" onClick={() => act({ action })}>{surface.label}</Button>
        </div>
      </div>
    </Dialog>
  )
}
