import { useEffect, useState } from 'react'
import { z } from 'zod'
import { NOTIFICATION_TEST_POLL_MS, NOTIFICATION_TEST_WAIT_MS } from '#notifications/browser-contract.ts'
import { androidNotifications } from '#web-shared/platform.ts'
import type { Command } from '#web-connection/connection.ts'
import { clearNotificationTest, onNotificationDeviceChange, onTestNotificationShown, rememberTestArrival, savedNotificationTest, sendTestNotification, testNotificationShown } from './browser.ts'

const sendingProblems = {
  failed: 'Othrys could not send the test notice. Try again.',
  expired: 'The test notice expired before it was sent.',
  unavailable: 'The test notice is no longer available. Send another test.',
}

const deliverySchema = z.object({
  status: z.enum([
    'queued',
    'accepted',
    'failed',
    'expired',
    'unavailable',
  ]),
  provider: z.string().optional(),
})

export function useTestNotification({
  command,
  connected,
}: {
  command: Command
  connected: boolean
}) {
  const native = androidNotifications()
  const receiver = native ? 'this app' : 'this browser'
  const restart = native ? 'Close the app, open it again and look once more.' : 'Quit the browser, open it again and look once more.'
  const systemHelp = native ? 'If nothing appeared, allow Othrys notifications in Android settings.' : 'If nothing appeared, allow this browser’s notifications in your system settings.'
  const [
    test,
    setTest,
  ] = useState(savedNotificationTest)
  const [
    message,
    setMessage,
  ] = useState('')

  useEffect(
    () => onTestNotificationShown({
      shown: ({ id }) => {
        const arrived = rememberTestArrival({ id })

        if (arrived) {
          setTest(arrived)
        }
      },
    }),
    [],
  )

  useEffect(
    () => {
      if (!test) {
        setMessage('')

        return
      }

      if (test.arrived) {
        setMessage('Test notice arrived')

        return
      }

      setMessage(`Sent, waiting for ${receiver}`)

      let stopped = false
      let checking = false
      let refreshed = false
      let timer: ReturnType<typeof setTimeout> | undefined

      const check = async () => {
        if (stopped) {
          return
        }

        if (checking) {
          refreshed = true

          return
        }

        checking = true
        let again = true

        try {
          const shown = await testNotificationShown({ id: test.id }).catch(() => undefined)

          if (stopped) {
            return
          }

          if (shown && test.id === '') {
            again = false
            const arrived = rememberTestArrival({ id: test.id })

            if (arrived) {
              setTest(arrived)
            }

            return
          }

          if (!connected) {
            again = false

            return
          }

          const answer = await command({
            name: 'notifications',
            args: [
              'test-status',
              test.id,
              test.deviceId,
            ],
          })

          if (stopped) {
            return
          }

          const delivery = deliverySchema.parse(answer)
          const waited = Date.now() - test.started >= NOTIFICATION_TEST_WAIT_MS

          if (delivery.status === 'failed' || delivery.status === 'expired' || delivery.status === 'unavailable') {
            setMessage(sendingProblems[delivery.status])
            again = false
          } else if (waited && delivery.status === 'accepted') {
            setMessage(`${delivery.provider ?? 'The push service'} has it, but ${receiver} has not confirmed arrival. ${restart}`)
            again = false
          } else if (waited) {
            setMessage('Othrys is still trying to send the test notice.')
          } else {
            setMessage(`Sent, waiting for ${receiver}`)
          }
        } catch {
          if (!stopped) {
            setMessage('The test notice status could not be checked. Reconnect to Othrys and look once more.')
          }
        } finally {
          checking = false

          if (!stopped && (again || refreshed)) {
            const delay = refreshed ? 0 : NOTIFICATION_TEST_POLL_MS
            refreshed = false
            timer = setTimeout(
              check,
              delay,
            )
          }
        }
      }

      const refresh = () => {
        clearTimeout(timer)
        void check()
      }

      const stopDevice = onNotificationDeviceChange({ changed: refresh })
      void check()
      addEventListener(
        'focus',
        refresh,
      )

      return () => {
        stopped = true
        stopDevice()
        clearTimeout(timer)
        removeEventListener(
          'focus',
          refresh,
        )
      }
    },
    [
      test,
      connected,
      command,
      receiver,
      restart,
    ],
  )

  return {
    message,
    systemHelp,
    arrived: test?.arrived === true,
    send: async ({ id }: { id: string }) => {
      try {
        await sendTestNotification({
          command,
          id,
        })
      } finally {
        setTest(savedNotificationTest())
      }
    },
    clear: () => {
      clearNotificationTest()
      setTest(undefined)
    },
  }
}
