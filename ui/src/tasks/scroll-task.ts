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
