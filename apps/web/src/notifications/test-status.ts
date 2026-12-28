import { useEffect, useState } from 'react'
import { z } from 'zod'
import { NOTIFICATION_TEST_POLL_MS, NOTIFICATION_TEST_WAIT_MS } from '#notifications/browser-contract.ts'
import type { Command } from '#web-connection/connection.ts'
import { clearNotificationTest, onTestNotificationShown, rememberTestArrival, savedNotificationTest, sendTestNotification, testNotificationShown } from './browser.ts'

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

      setMessage('Sent, waiting for this browser')

      let stopped = false
      let checking = false
      let timer: ReturnType<typeof setTimeout> | undefined

      const check = async () => {
        if (stopped || checking) {
          return
        }

        checking = true
        let again = true

        try {
          const shown = await testNotificationShown({ id: test.id }).catch(() => undefined)

          if (stopped) {
            return
          }

          if (shown) {
            const arrived = rememberTestArrival({ id: test.id })

            if (arrived) {
              setTest(arrived)
            }

            return
          }

          if (!connected) {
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
            setMessage(delivery.status === 'expired' ? 'The test notice expired before it was sent.' : 'Othrys could not send the test notice. Try again.')
            again = false
          } else if (waited && delivery.status === 'accepted') {
            setMessage(`${delivery.provider ?? 'The push service'} has it, but this browser has not confirmed arrival. Quit the browser, open it again and look once more.`)
            again = false
          } else if (waited) {
            setMessage('Othrys is still trying to send the test notice.')
          }
        } catch {
          if (!stopped) {
            setMessage('The test notice status could not be checked. Reconnect to Othrys and look once more.')
          }
        } finally {
          checking = false
        }

        if (!stopped && again) {
          timer = setTimeout(
            check,
            NOTIFICATION_TEST_POLL_MS,
          )
        }
      }

      const refresh = () => {
        clearTimeout(timer)
        void check()
      }

      void check()
      addEventListener(
        'focus',
        refresh,
      )

      return () => {
        stopped = true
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
    ],
  )

  return {
    message,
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
