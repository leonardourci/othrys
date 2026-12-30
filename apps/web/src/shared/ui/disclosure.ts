import { kept } from '#web-shared/stable.ts'
import { useCallback, useState } from 'react'

export function disclosureValue<T>({
  current,
  opened,
  closed,
  same = ({
    current,
    opened,
  }) => Object.is(
    current,
    opened,
  ),
}: {
  current: T
  opened: T
  closed: T
  same?({
    current,
    opened,
  }: {
    current: T
    opened: T
  }): boolean
}): T {
  return same({
    current,
    opened,
  }) ? closed : opened
}

// An opener whose state lives elsewhere (a route, a store, the DOM) runs this: it hides when open, otherwise shows.
export function activateDisclosure<Shown, Hidden = Shown>({
  open,
  show,
  hide,
}: {
  open: boolean
  show(): Shown
  hide(): Hidden
}): Shown | Hidden {
  return disclosureValue({
    current: open,
    opened: true,
    closed: false,
  }) ? show() : hide()
}

export function useDisclosure({ initial = false }: { initial?: boolean } = {}) {
  const [
    open,
    setOpen,
  ] = useState(initial)
  const toggle = useCallback(
    () => setOpen(current => disclosureValue({
      current,
      opened: true,
      closed: false,
    })),
    [],
  )
  const close = useCallback(
    () => setOpen(false),
    [],
  )
  const show = useCallback(
    () => setOpen(true),
    [],
  )

  return [
    open,
    toggle,
    close,
    show,
  ] as const
}

export function sameDisclosureValue<T>({
  current,
  opened,
}: {
  current: T
  opened: T
}): boolean {
  return kept({
    previous: current,
    next: opened,
  }) === current
}
