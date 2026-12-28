import { useEffect, useRef, useSyncExternalStore } from 'react'
import { TITAN_CARD } from '#titan/identity.ts'
import type { Receipt, useTitan } from '#web-connection/connection.ts'
import { openWorkspaceTarget } from '#web-app/workspace-target.ts'
import { log } from '#web-app/log.ts'
import { CommandFailure } from '#web-shared/pending-intents.ts'
import { clearReadNotifications, onNotificationOpen, restoreNotifications } from './browser.ts'
import { notificationSnapshot, subscribeNotifications } from './resource.ts'

type Connection = ReturnType<typeof useTitan>

export function useNotifications({
  connection,
  notify,
}: {
  connection: Pick<Connection, 'connected' | 'navigation' | 'command' | 'commandFor' | 'navigate'>
  notify({ text }: { text: string }): void
}) {
  const page = useSyncExternalStore(
    subscribeNotifications,
    notificationSnapshot,
  )
  const latest = useRef({
    connection,
    notify,
  })
  latest.current = {
    connection,
    notify,
  }
  const opening = useRef<string | undefined>(undefined)
  const id = new URLSearchParams(connection.navigation.search).get('notification')
  const current = connection.navigation.titanId

  useEffect(
    () => onNotificationOpen({
      open: ({ url }) => {
        const {
          connection,
          notify,
        } = latest.current
        const next = new URL(url)

        if (next.pathname === '/') {
          next.pathname = `/titan/${encodeURIComponent(connection.navigation.titanId)}/`
        }

        connection.navigate({ url: next.href }).catch((error: Error) => {
          notify({ text: error.message })
        })
      },
    }),
    [],
  )

  useEffect(
    () => {
      if (!connection.connected) {
        return
      }

      const restore = async () => {
        try {
          await restoreNotifications({ command: latest.current.connection.command })
          await clearReadNotifications({ ids: notificationSnapshot().read })
        } catch (error) {
          log({
            level: 'warn',
            operation: 'page.notification-restore',
            name: error instanceof Error ? error.name : 'unknown',
            error: new Error('Device notifications could not be restored; setup will retry on return'),
          })
        }
      }

      restore()
      addEventListener(
        'focus',
        restore,
      )

      return () => removeEventListener(
        'focus',
        restore,
      )
    },
    [connection.connected],
  )

  useEffect(
    () => {
      clearReadNotifications({ ids: page.read }).catch((error: unknown) => {
        log({
          level: 'warn',
          operation: 'page.notification-read',
          name: error instanceof Error ? error.name : 'unknown',
          error: new Error('Read notifications could not be cleared on this device'),
        })
      })
    },
    [page.read],
  )

  useEffect(
    () => {
      if (!connection.connected || !id || opening.current === id) {
        return
      }

      opening.current = id

      const open = async () => {
        let result: Receipt

        try {
          result = await connection.commandFor({ id: current })({
            name: 'notifications',
            args: [
              'open',
              id,
            ],
          })
        } catch (error) {
          const unavailable = error instanceof CommandFailure
            && error.outcome === 'refused'
            && [
              'NOT_FOUND',
              'VALIDATION_ERROR',
            ].includes(error.code)
          const url = new URL(location.href)

          if (unavailable && url.searchParams.get('notification') === id) {
            url.searchParams.delete('notification')
            await connection.navigate({
              url: url.href,
              replace: true,
            })
          }

          throw error
        }

        const targetTitan = typeof result.titanId === 'string' ? result.titanId : current
        const target = result.target as {
          kind?: string
          id?: string
        } | undefined
        const url = new URL(location.href)

        if (url.searchParams.get('notification') !== id) {
          return
        }

        url.searchParams.delete('notification')

        if (result.missing === true) {
          await connection.navigate({
            url: url.href,
            replace: true,
          })
          notify({ text: 'This task is no longer available.' })
        } else if (target?.kind === 'schedule' && typeof target.id === 'string') {
          url.searchParams.set(
            'schedule',
            target.id,
          )
          await connection.navigate({
            url: url.href,
            replace: true,
          })
        } else if (target?.kind === 'task' && typeof target.id === 'string') {
          if (target.id === TITAN_CARD) {
            await connection.navigate({
              url: url.href,
              replace: true,
            })
          } else {
            await openWorkspaceTarget({
              navigate: ({ url }) => connection.navigate({
                url,
                replace: true,
              }),
              target: {
                titan: targetTitan,
                id: target.id,
              },
            })
          }
        } else {
          throw new Error('This notification is no longer available.')
        }
      }

      open().catch((error: Error) => notify({ text: error.message }))
        .finally(() => {
          opening.current = undefined
        })
    },
    [
      connection.connected,
      current,
      id,
      connection.commandFor,
      connection.navigate,
      notify,
    ],
  )
}
