import type { ReactNode } from 'react'
import { CHIP_SOURCE } from './message-selection.ts'

export function Sourced({
  markdown,
  children,
}: {
  markdown: string
  children: ReactNode
}) {
  return <span {...{ [CHIP_SOURCE]: markdown }}>{children}</span>
}
