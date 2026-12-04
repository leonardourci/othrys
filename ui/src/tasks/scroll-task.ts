export function afterTaskLayout({ signal }: { signal: AbortSignal }): Promise<boolean> {
  if (signal.aborted) {
    return Promise.resolve(false)
  }

  return new Promise(resolve => {
    let frame = 0

    const finish = ({ ready }: { ready: boolean }) => {
      cancelAnimationFrame(frame)
      signal.removeEventListener(
        'abort',
        abort,
      )
      resolve(ready)
    }

    const abort = () => finish({ ready: false })
    signal.addEventListener(
      'abort',
      abort,
      { once: true },
    )
    frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => finish({ ready: !signal.aborted }))
    })
  })
}

// A closing card shrinks over several frames, so a scroll measured sooner lands short.
export async function afterSteadyLayout({
  element,
  signal,
}: {
  element: HTMLElement
  signal: AbortSignal
}): Promise<boolean> {
  let bounds = element.getBoundingClientRect()

  for (let checks = 0; checks < 15; checks++) {
    if (!await afterTaskLayout({ signal })) {
      return false
    }

    const next = element.getBoundingClientRect()
    const steady = [
      'top',
      'left',
      'width',
      'height',
    ].every(key =>
      next[key as keyof DOMRect] === bounds[key as keyof DOMRect])

    if (steady) {
      return true
    }

    bounds = next
  }

  return !signal.aborted
}

export async function scrollTask({
  element,
  signal,
  nearest = false,
}: {
  element: HTMLElement
  signal: AbortSignal
  nearest?: boolean
}): Promise<boolean> {
  const kanban = element.closest<HTMLElement>('.workspace-axis')
    ?? element.closest<HTMLElement>('.kanban')
  const column = element.closest<HTMLElement>('[data-column]')
  const cards = element.closest<HTMLElement>('.column-cards')

  if (!kanban || !column || !cards || !element.isConnected || signal.aborted) {
    return false
  }

  const viewport = kanban.getBoundingClientRect()
  const bounds = column.getBoundingClientRect()
  const left = viewport.left + kanban.clientLeft
  const right = left + kanban.clientWidth
  const shift = bounds.width > kanban.clientWidth || bounds.left < left
    ? bounds.left - left : bounds.right > right ? bounds.right - right : 0
  const x = Math.round(Math.max(
    0,
    Math.min(
      kanban.scrollWidth - kanban.clientWidth,
      kanban.scrollLeft + shift,
    ),
  ))
  const cardBounds = element.getBoundingClientRect()
  const contentBounds = cards.getBoundingClientRect()
  const spacing = getComputedStyle(cards)
  const top = contentBounds.top + cards.clientTop + parseFloat(spacing.paddingTop)
  const bottom = contentBounds.top + cards.clientTop + cards.clientHeight
    - parseFloat(spacing.paddingBottom)
  const shiftY = nearest && cardBounds.height <= bottom - top && cardBounds.top >= top
    ? Math.max(
      0,
      cardBounds.bottom - bottom,
    ) : cardBounds.top - top
  const y = Math.round(Math.max(
    0,
    Math.min(
      cards.scrollHeight - cards.clientHeight,
      cards.scrollTop + shiftY,
    ),
  ))

  kanban.scrollTo({ left: x })
  cards.scrollTo({ top: y })

  return true
}

export async function openTaskCard({
  find,
  expand,
  settle,
  opened,
  align,
  signal,
}: {
  find(): HTMLElement | null
  expand(): void
  settle(): Promise<boolean>
  opened({ element }: { element: HTMLElement }): void
  align({ element }: { element: HTMLElement }): Promise<boolean>
  signal: AbortSignal
}): Promise<HTMLElement | null> {
  if (!find() && !await settle()) {
    return null
  }

  if (!find() || signal.aborted) {
    return null
  }

  expand()

  if (!await settle()) {
    return null
  }

  const element = find()

  if (!element || signal.aborted) {
    return null
  }

  opened({ element })

  return await align({ element }) && element.isConnected && !signal.aborted ? element : null
}
