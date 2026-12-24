import { useState } from 'react'
import { clock, fullTime } from '#web-shared/time.ts'
import { InlineButton } from '#web-shared/ui/controls.tsx'

export function TouchLineTime({ at }: { at: string }) {
  const [
    full,
    setFull,
  ] = useState(false)

  return (
    <InlineButton aria-expanded={full} onClick={() => setFull(!full)}>
      <time dateTime={at}>{full ? fullTime({ at }) : clock({ at })}</time>
    </InlineButton>
  )
}
