import { useEffect, useRef } from 'react'

export function useLeave({ run }: { run(): void }) {
  const latest = useRef(run)
  latest.current = run

  useEffect(
    () => () => latest.current(),
    [],
  )
}
