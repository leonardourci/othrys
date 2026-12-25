import { useEffect, useState } from 'react'

const listeners = new Set<() => void>()
let waits = false

export const newerVersionWaits = () => {
  waits = true
  listeners.forEach(changed => changed())
}

export function useNewerVersion() {
  const [
    waiting,
    setWaiting,
  ] = useState(waits)

  useEffect(
    () => {
      const update = () => setWaiting(waits)
      listeners.add(update)
      update()

      return () => {
        listeners.delete(update)
      }
    },
    [],
  )

  return waiting
}
