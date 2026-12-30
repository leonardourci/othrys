import { disclosureValue } from '#web-shared/ui/disclosure.ts'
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
    expanded,
    setExpanded,
  ] = useState(open ?? false)
  const summaryPadding = leading ? 'pl-5' : 'pr-5'
  const position = leading ? 'inset-y-0 left-0 flex items-center text-inherit' : 'top-0 right-0.5 text-muted'

  return (
    <details
      className={`disclosure ${className}`}
      open={open}
      onToggle={event => {
        const opened = event.currentTarget.open
        setExpanded(opened)
        onToggle?.({ open: opened })
      }}
    >
      <summary
        onClick={event => {
          event.preventDefault()
          const details = event.currentTarget.parentElement as HTMLDetailsElement
          details.open = disclosureValue({
            current: details.open,
            opened: true,
            closed: false,
          })
        }}
        className={`relative cursor-pointer list-none text-ui in-[.ask]:py-0.75 [&::-webkit-details-marker]:hidden ${summaryPadding}`}
      >
        {typeof title === 'function' ? title({ open: expanded }) : title}
        <span className={`disclosure-chevron absolute ${position}`} aria-hidden="true"><DisclosureChevron expanded={expanded} /></span>
      </summary>
      <div className="disclosure-body pt-2">{children}</div>
    </details>
  )
}
