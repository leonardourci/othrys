import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { Command } from '#web-connection/connection.ts'
import { Button, Switch } from '#web-shared/ui/controls.tsx'
import { SettingStack } from '#web-shared/ui/setting-row.tsx'
import { Help } from '#web-settings/titan-settings.tsx'
import { disableNotifications, enableNotifications, notificationHelp, notificationStatus, onNotificationDeviceChange, sendTestNotification } from './browser.ts'
import { notificationSnapshot, subscribeNotifications } from './resource.ts'

export function NotificationSettings({
  command,
  connected,
}: {
  command: Command
  connected: boolean
}) {
  const page = useSyncExternalStore(
    subscribeNotifications,
    notificationSnapshot,
  )
  const [
    status,
    setStatus,
  ] = useState<{
    checked: boolean
    help?: string
  }>({
    checked: false,
    help: notificationHelp(),
  })
  const [
    pending,
    setPending,
  ] = useState(false)
  const [
    error,
    setError,
  ] = useState('')
  const [
    sent,
    setSent,
  ] = useState(false)
  const revision = useRef(0)
  const testId = useRef<string | undefined>(undefined)
  const unsupported = notificationHelp()

  const refresh = async () => {
    const attempt = revision.current

    try {
      const next = await notificationStatus({ devices: notificationSnapshot().devices })

      if (attempt === revision.current) {
        setStatus(next)
      }
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Notification settings could not be read.')
    }
  }

  useEffect(
    () => {
      refresh()
      const stop = onNotificationDeviceChange({
        changed: () => {
          setError(''); refresh()
        },
      })
      addEventListener(
        'focus',
        refresh,
      )
      addEventListener(
        'storage',
        refresh,
      )

      return () => {
        stop()
        removeEventListener(
          'focus',
          refresh,
        ); removeEventListener(
          'storage',
          refresh,
        )
      }
    },
    [page.devices],
  )

  const change = async ({ value }: { value: boolean }) => {
    revision.current += 1
    setPending(true)
    setError('')
    setSent(false)
    setStatus(current => ({
      ...current,
      checked: value,
    }))

    try {
      if (value) {
        await enableNotifications({ command })
      } else {
        await disableNotifications({ command })
      }
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Notification settings could not be changed.')
    } finally {
      setPending(false); await refresh()
    }
  }

  const test = async () => {
    setPending(true)
    setError('')
    setSent(false)
    const id = testId.current ?? crypto.randomUUID()
    testId.current = id

    try {
      await sendTestNotification({
        command,
        id,
      })
      testId.current = undefined
      setSent(true)
    } catch (error) {
      setError(error instanceof Error ? error.message : 'The test notice could not be queued.')
    } finally {
      setPending(false)
    }
  }

  return (
    <SettingStack>
      <Switch
        label="Notifications on this device"
        quiet
        checked={status.checked}
        disabled={pending || Boolean(unsupported) || (!connected && !status.checked)}
        onChange={change}
      />
      {status.help && <Help text={status.help} />}
      <Help text="If you enable both the browser and the app on this phone, both will alert you." />
      <Help text="Notification text can appear on your lock screen. Your phone settings control previews." />
      <Button variant="surface" disabled={!status.checked || pending || !connected} onClick={test}>Send a test notice</Button>
      {pending && <p role="status" className="text-ui text-muted">Checking…</p>}
      {sent && <p role="status" className="text-ui text-muted">Test notice queued. Check this device’s notifications.</p>}
      {error && <p role="alert" className="text-ui text-red">{error}</p>}
    </SettingStack>
  )
}
