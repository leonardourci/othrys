import { useEffect, useRef } from 'react'

// Runs once when the component goes away, with what its last render knew.
export function useLeave({ run }: { run(): void }) {
  const latest = useRef(run)
  latest.current = run

  useEffect(
    () => () => latest.current(),
    [],
  )
}
