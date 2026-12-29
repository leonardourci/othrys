import { useEffect } from 'react'

const requestScreenLockIfAllowed = () => navigator.wakeLock.request('screen').catch(() => null)

const releaseScreenLockIfAllowed = ({ lock }: { lock: WakeLockSentinel }) =>
  lock.release().catch(() => undefined)

export function useScreenAwake({ active }: { active: boolean }) {
  useEffect(
    () => {
      if (!active || !navigator.wakeLock) {
        return
      }

      let closed = false
      let pending = false
      let visibilityRevision = 0
      let held: WakeLockSentinel | null = null

      const acquire = async () => {
        if (closed || pending || document.visibilityState !== 'visible' || (held && !held.released)) {
          return
        }

        pending = true
        const requestedAt = visibilityRevision
        const lock = await requestScreenLockIfAllowed()
        pending = false

        if (lock && closed) {
          await releaseScreenLockIfAllowed({ lock })
        } else if (lock) {
          held = lock
        }

        if (requestedAt !== visibilityRevision) {
          void acquire()
        }
      }

      const visible = () => {
        visibilityRevision += 1
        void acquire()
      }

      document.addEventListener(
        'visibilitychange',
        visible,
      )
      void acquire()

      return () => {
        closed = true
        document.removeEventListener(
          'visibilitychange',
          visible,
        )

        if (held) {
          void releaseScreenLockIfAllowed({ lock: held })
        }
      }
    },
    [active],
  )
}
