import { useState, type ReactNode } from 'react'
import { DisclosureChevron } from './disclosure-chevron.tsx'

export function Disclosure({
  title,
  children,
  className = '',
  open,
  onToggle,
  leading = false,
}: {
  title: ReactNode | (({ open }: { open: boolean }) => ReactNode)
  children: ReactNode
  className?: string
  open?: boolean
  leading?: boolean
  onToggle?({ open }: { open: boolean }): void
}) {
  const [
    nativeOpen,
    setNativeOpen,
  ] = useState(open ?? false)
  const expanded = nativeOpen
  const summaryPadding = leading ? 'pl-3.5' : 'pr-5'
  const position = leading ? 'left-0 text-inherit' : 'right-0.5 text-muted'

  return (
    <details
      className={`disclosure ${className}`}
      open={open}
      onToggle={event => {
        const opened = event.currentTarget.open
        setNativeOpen(opened)
        onToggle?.({ open: opened })
      }}
    >
      <summary className={`relative cursor-pointer list-none text-ui in-[.ask]:py-0.75 [&::-webkit-details-marker]:hidden ${summaryPadding}`}>
        {typeof title === 'function' ? title({ open: expanded }) : title}
        <span className={`disclosure-chevron absolute top-0 ${position}`} aria-hidden="true"><DisclosureChevron expanded={expanded} /></span>
      </summary>
      <div className="disclosure-body pt-2">{children}</div>
    </details>
  )
}
