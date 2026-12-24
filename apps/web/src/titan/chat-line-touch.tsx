import { useState, type ReactNode } from 'react'
import { InlineButton } from '#web-shared/ui/controls.tsx'

export function TouchLineDetail({
  detail,
  children,
}: {
  detail: ReactNode
  children: ReactNode
}) {
  const [
    open,
    setOpen,
  ] = useState(false)

  return (
    <InlineButton aria-expanded={open} onClick={() => setOpen(!open)}>
      {open ? detail : children}
    </InlineButton>
  )
}
