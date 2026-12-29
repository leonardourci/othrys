import type { ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { create } from 'zustand'

// The task card that is open as a modal, focused or with a drawing. Nothing outside it can be seen above it or pressed.
export const useModalCard = create<HTMLElement | null>(() => null)

export function AboveModalCard({ children }: { children: ReactNode }) {
  return createPortal(
    children,
    useModalCard() ?? document.body,
  )
}
