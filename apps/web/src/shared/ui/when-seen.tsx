import { useEffect, useRef } from 'react'

export function WhenSeen({ load }: { load(): void }) {
  const sentinel = useRef<HTMLDivElement>(null)

  useEffect(
    () => {
      const node = sentinel.current

      if (!node) {
        return
      }

      const observer = new IntersectionObserver(entries => {
        if (entries.some(entry => entry.isIntersecting)) {
          observer.disconnect()
          load()
        }
      })
      observer.observe(node)

      return () => observer.disconnect()
    },
    [load],
  )

  return <div ref={sentinel} className="h-px" aria-hidden="true" />
}
