import { useDisclosure } from '#web-shared/ui/disclosure.ts'
import { type ReactNode } from 'react'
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
    toggleOpen,
  ] = useDisclosure({ initial: false })

  return (
    <InlineButton aria-expanded={open} onClick={() => toggleOpen()}>
      {open ? detail : children}
    </InlineButton>
  )
}
