import { useEffect } from 'react'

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

      const release = async ({ lock }: { lock: WakeLockSentinel }) => {
        try {
          await lock.release()
        } catch {
          // Wake locks are optional; a browser refusal must not interrupt dictation.
        }
      }

      const acquire = async () => {
        if (closed || pending || document.visibilityState !== 'visible' || (held && !held.released)) {
          return
        }

        pending = true
        const requestedAt = visibilityRevision

        try {
          const lock = await navigator.wakeLock.request('screen')

          if (closed) {
            await release({ lock })
          } else {
            held = lock
          }
        } catch {
          // Browsers can refuse a wake lock, including when power is low.
        } finally {
          pending = false

          if (requestedAt !== visibilityRevision) {
            void acquire()
          }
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
          void release({ lock: held })
        }
      }
    },
    [active],
  )
}
