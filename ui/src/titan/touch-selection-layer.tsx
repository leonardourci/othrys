import { useEffect, useLayoutEffect, useRef, type PointerEvent as ReactPointerEvent, type RefObject } from 'react'
import { ICON_SIZE, Icon } from '#web-shared/icons.tsx'
import { Button } from '#web-shared/ui/controls.tsx'
import { isEditing } from '#web-shared/ui/focus.ts'
import { applyRuntimeStyle } from '#web-shared/ui/runtime-style.ts'
import { ownOwner, setOwnRange, useOwnRange } from './touch-selection.ts'
import { lineBoxes, nearestWord, readWords, relocate, wordsRange, type Word } from './touch-words.ts'

const DOUBLE_TAP_MS = 350
const TAP_SLOP = 24
const MOVE_SLOP = 10
const WORD_SLOP = 10
const HANDLE_LIFT = 14
const KNOB = 10
const EDGE = 56
const SCROLL_STEP = 10
const INTERACTIVE = 'a, button, summary, input, textarea'
const GRIPS = '[data-selection-handle], [data-selection-zone]'
// The selected word's own half grabs its end. It sits above the knobs, so inside a word the half decides.
const ZONE = 'absolute z-4 touch-none'
const SHADE = 'absolute rounded-xs bg-(--comment-emphasis)'
const PASSIVE = { passive: true }

type Point = {
  x: number
  y: number
}

type Tap = Point & { at: number }

type Read = {
  scope: Element
  words: Word[]
  width: number
}

type Edge = 'start' | 'end'

type Grab = ({
  event,
  lift,
}: {
  event: ReactPointerEvent<HTMLButtonElement>
  lift: number
}) => void

function scrollParent({ element }: { element: HTMLElement }) {
  for (let parent = element.parentElement; parent; parent = parent.parentElement) {
    if (/auto|scroll/.test(getComputedStyle(parent).overflowY)) {
      return parent
    }
  }

  return null
}

const near = ({
  from,
  to,
  within,
}: {
  from: Point
  to: Point
  within: number
}) => Math.hypot(
  to.x - from.x,
  to.y - from.y,
) < within

// A line the height of the text with a knob outside the selection: above the start, below the end. Only the
// knob takes touches, so the words beside the line still scroll the page.
function Handle({
  end,
  ref,
  label,
  grab,
}: {
  end: boolean
  ref: RefObject<HTMLDivElement | null>
  label: string
  grab: Grab
}) {
  const knob = (
    <button
      type="button"
      className="pointer-events-auto flex h-2.5 w-5 shrink-0 touch-none justify-center"
      data-selection-handle={end ? 'end' : 'start'}
      aria-label={label}
      onPointerDown={event => grab({
        event,
        lift: end ? -HANDLE_LIFT : HANDLE_LIFT,
      })}
    ><span className="block size-2.5 rounded-full bg-gold" />
    </button>
  )

  return (
    <div
      ref={ref}
      className="selection-handle pointer-events-none absolute z-3 flex w-5 -translate-x-1/2 flex-col items-center"
    >
      {!end && knob}
      <span className="block w-0.5 flex-1 bg-gold" />
      {end && knob}
    </div>
  )
}

function Zone({
  edge,
  ref,
  grab,
}: {
  edge: Edge
  ref: RefObject<HTMLButtonElement | null>
  grab: Grab
}) {
  return (
    <button
      ref={ref}
      type="button"
      className={ZONE}
      data-selection-zone={edge}
      tabIndex={-1}
      aria-hidden="true"
      onPointerDown={event => grab({
        event,
        lift: 0,
      })}
    />
  )
}

export function TouchSelectionLayer({
  host,
  scope,
  within = '',
  skip,
  keep,
  copy,
}: {
  host: RefObject<HTMLElement | null>
  // The piece of text a tapped element belongs to. A selection never leaves its piece.
  scope({ target }: { target: Element }): Element | null
  // Where the piece's selectable text lives, when only part of it is.
  within?: string
  // Text inside this selector is not selectable.
  skip: string
  // Taps inside this selector belong to the selection's own bar.
  keep: string
  // Shows a bar with Copy under the selection when no bar of its own exists.
  copy?({ text }: { text: string }): void
}) {
  const range = useOwnRange()
  const mine = range && ownOwner() === host.current ? range : null
  const shade = useRef<HTMLDivElement>(null)
  const start = useRef<HTMLDivElement>(null)
  const end = useRef<HTMLDivElement>(null)
  const startZone = useRef<HTMLButtonElement>(null)
  const endZone = useRef<HTMLButtonElement>(null)
  const bar = useRef<HTMLDivElement>(null)
  // The word list and the selected words (a to b) live here, apart from the DOM: only a double tap, a resize
  // or a re-rendered message reads layout again.
  const read = useRef<Read | null>(null)
  const chosen = useRef<{
    a: number
    b: number
  } | null>(null)
  const barWidth = useRef(0)

  const commit = ({
    a,
    b,
    quiet = false,
  }: {
    a: number
    b: number
    quiet?: boolean
  }) => {
    const element = host.current

    if (element && read.current) {
      chosen.current = {
        a,
        b,
      }
      setOwnRange({
        range: wordsRange({
          words: read.current.words,
          a,
          b,
        }),
        host: element,
        quiet,
      })
    }
  }

  const reread = ({ piece }: { piece: Element }) => {
    const element = host.current

    if (!element || !piece.isConnected) {
      return null
    }

    const origin = element.getBoundingClientRect()
    const words = readWords({
      scope: piece,
      within,
      skip,
      origin,
    })
    const before = read.current
    const spot = before && chosen.current ? relocate({
      before: before.words,
      after: words,
      ...chosen.current,
    }) : null
    read.current = {
      scope: piece,
      words,
      width: origin.width,
    }

    return {
      origin,
      spot,
    }
  }

  // True when the cached words still belong to the page: a message that re-rendered is read again.
  const current = () => {
    const cached = read.current
    const picked = chosen.current

    if (!cached || !picked) {
      return false
    }

    const live = [
      cached.words[picked.a],
      cached.words[picked.b],
    ].every(word => word?.node.isConnected && word.node.data.length >= word.end)

    if (live) {
      return true
    }

    const fresh = reread({ piece: cached.scope })

    if (fresh?.spot) {
      commit(fresh.spot)

      return true
    }

    setOwnRange({ range: null })

    return false
  }

  useEffect(
    () => {
      const element = host.current

      if (!element) {
        return
      }

      element.dataset.ownSelection = ''
      let last: Tap | null = null
      let down: Tap | null = null

      const pressed = (event: PointerEvent) => {
        down = {
          at: event.timeStamp,
          x: event.clientX,
          y: event.clientY,
        }
      }

      const released = (event: PointerEvent) => {
        const target = event.target instanceof Element ? event.target : null
        const at = {
          at: event.timeStamp,
          x: event.clientX,
          y: event.clientY,
        }

        if (!target || !down || !near({
          from: down,
          to: at,
          within: MOVE_SLOP,
        }) || target.closest(`${keep}, ${GRIPS}`)) {
          return
        }

        const plain = !target.closest(INTERACTIVE) && !isEditing({ target })
        const doubled = last && at.at - last.at < DOUBLE_TAP_MS && near({
          from: last,
          to: at,
          within: TAP_SLOP,
        })
        last = doubled ? null : at
        const piece = plain && doubled ? scope({ target }) : null
        const fresh = piece ? reread({ piece }) : null
        const word = fresh && read.current ? nearestWord({
          words: read.current.words,
          x: at.x - fresh.origin.left,
          y: at.y - fresh.origin.top,
          within: WORD_SLOP,
        }) : -1

        if (word < 0) {
          setOwnRange({ range: null })

          return
        }

        commit({
          a: word,
          b: word,
        })
      }

      element.addEventListener(
        'pointerdown',
        pressed,
        PASSIVE,
      )
      element.addEventListener(
        'pointerup',
        released,
        PASSIVE,
      )

      return () => {
        element.removeEventListener(
          'pointerdown',
          pressed,
        )
        element.removeEventListener(
          'pointerup',
          released,
        )
        delete element.dataset.ownSelection

        if (ownOwner() === element) {
          setOwnRange({ range: null })
        }
      }
    },
    // The callbacks close over props only, which are stable for a mounted layer.
    [
      host,
      keep,
      scope,
    ],
  )

  // A tap anywhere else ends the selection. These listeners exist only while a selection does.
  useEffect(
    () => {
      const element = host.current

      if (!mine || !element) {
        return
      }

      let down: Point | null = null

      const pressed = (event: PointerEvent) => {
        down = {
          x: event.clientX,
          y: event.clientY,
        }
      }

      const released = (event: PointerEvent) => {
        const target = event.target instanceof Element ? event.target : null

        if (target && down && !element.contains(target) && !target.closest(keep) && near({
          from: down,
          to: {
            x: event.clientX,
            y: event.clientY,
          },
          within: MOVE_SLOP,
        })) {
          setOwnRange({ range: null })
        }
      }

      document.addEventListener(
        'pointerdown',
        pressed,
        PASSIVE,
      )
      document.addEventListener(
        'pointerup',
        released,
        PASSIVE,
      )

      return () => {
        document.removeEventListener(
          'pointerdown',
          pressed,
        )
        document.removeEventListener(
          'pointerup',
          released,
        )
      }
    },
    [
      host,
      keep,
      mine,
    ],
  )

  // Placing the shading, handles and bar only writes styles from the cached boxes.
  useLayoutEffect(
    () => {
      const element = host.current
      const shading = shade.current

      if (!element || !mine || !shading) {
        read.current = null
        chosen.current = null
        barWidth.current = 0

        return
      }

      const paint = () => {
        const cached = read.current
        const picked = chosen.current

        if (!cached || !picked) {
          return
        }

        const lines = lineBoxes({
          words: cached.words,
          ...picked,
        })

        while (shading.children.length > lines.length) {
          shading.lastElementChild?.remove()
        }

        lines.forEach((
          line,
          index,
        ) => {
          let piece = shading.children[index] as HTMLElement | undefined

          if (!piece) {
            piece = document.createElement('div')
            piece.className = SHADE
            shading.append(piece)
          }

          applyRuntimeStyle({
            element: piece,
            values: {
              top: line.top,
              left: line.left,
              width: line.right - line.left,
              height: line.bottom - line.top,
            },
          })
        })

        const first = cached.words[picked.a]!.box
        const final = cached.words[picked.b]!.box

        if (start.current) {
          applyRuntimeStyle({
            element: start.current,
            values: {
              top: first.top - KNOB,
              left: first.left,
              height: first.bottom - first.top + KNOB,
            },
          })
        }

        if (end.current) {
          applyRuntimeStyle({
            element: end.current,
            values: {
              top: final.top,
              left: final.right,
              height: final.bottom - final.top + KNOB,
            },
          })
        }

        for (const [
          zone,
          box,
          half,
        ] of [
            [
              startZone.current,
              first,
              0,
            ],
            [
              endZone.current,
              final,
              0.5,
            ],
          ] as const) {
          if (zone) {
            const width = (box.right - box.left) / 2
            applyRuntimeStyle({
              element: zone,
              values: {
                top: box.top,
                left: box.left + half * 2 * width,
                width,
                height: box.bottom - box.top,
              },
            })
          }
        }

        if (bar.current) {
          barWidth.current ||= bar.current.offsetWidth
          applyRuntimeStyle({
            element: bar.current,
            values: {
              top: final.bottom + KNOB + 6,
              left: Math.max(
                0,
                Math.min(
                  final.right,
                  cached.width - barWidth.current,
                ),
              ),
            },
          })
        }
      }

      paint()
    },
    // paint only reads refs.
    [
      host,
      mine,
    ],
  )

  const active = Boolean(mine)

  // A resize is the one time the cached words are measured again. The observer exists only while a selection does.
  useLayoutEffect(
    () => {
      const element = host.current

      if (!element || !active) {
        return
      }

      let first = true

      const observer = new ResizeObserver(() => {
        if (first) {
          first = false

          return
        }

        const cached = read.current
        const fresh = cached ? reread({ piece: cached.scope }) : null

        if (fresh?.spot) {
          commit(fresh.spot)
        } else {
          setOwnRange({ range: null })
        }
      })
      observer.observe(element)

      return () => observer.disconnect()
    },
    // reread and commit only read refs and stable props.
    [
      host,
      active,
    ],
  )

  if (!mine) {
    return null
  }

  const grab = ({
    event,
    edge,
    lift,
  }: {
    event: ReactPointerEvent<HTMLButtonElement>
    edge: Edge
    lift: number
  }) => {
    const element = host.current

    if (!element || !current()) {
      return
    }

    const handle = event.currentTarget
    handle.setPointerCapture(event.pointerId)
    const scroller = scrollParent({ element })
    const origin = {
      x: event.clientX,
      y: event.clientY,
    }
    let point = origin
    let moved = false
    let dirty = false
    let frame = 0
    // Measured once, when the finger first leaves the handle, never per frame.
    let frame0: {
      host: DOMRect
      top: number
      bottom: number
      scroll: number
    } | null = null

    // The word under the finger, from cached boxes only.
    const apply = () => {
      const cached = read.current
      const picked = chosen.current

      if (!cached || !picked || !frame0) {
        return
      }

      dirty = false
      const index = nearestWord({
        words: cached.words,
        x: point.x - frame0.host.left,
        y: point.y - frame0.host.top + ((scroller?.scrollTop ?? 0) - frame0.scroll)
          + lift,
      })
      const next = edge === 'start' ? {
        a: Math.min(
          index,
          picked.b,
        ),
        b: picked.b,
      } : {
        a: picked.a,
        b: Math.max(
          index,
          picked.a,
        ),
      }

      if (index >= 0 && (next.a !== picked.a || next.b !== picked.b)) {
        commit({
          ...next,
          quiet: true,
        })
      }
    }

    // Runs once per frame while the finger drags: the pointer only records where it is.
    const step = () => {
      let scrolled = false

      if (scroller && frame0) {
        const direction = point.y < frame0.top + EDGE ? -1 : point.y > frame0.bottom - EDGE ? 1 : 0

        if (direction) {
          scroller.scrollTop += direction * SCROLL_STEP
          scrolled = true
        }
      }

      if (dirty || scrolled) {
        apply()
      }

      frame = requestAnimationFrame(step)
    }

    const move = (moving: PointerEvent) => {
      point = {
        x: moving.clientX,
        y: moving.clientY,
      }

      if (!moved && near({
        from: origin,
        to: point,
        within: MOVE_SLOP,
      })) {
        return
      }

      if (!moved) {
        moved = true
        const bounds = scroller?.getBoundingClientRect()
        frame0 = {
          host: element.getBoundingClientRect(),
          top: Math.max(
            bounds?.top ?? 0,
            0,
          ),
          bottom: Math.min(
            bounds?.bottom ?? innerHeight,
            innerHeight,
          ),
          scroll: scroller?.scrollTop ?? 0,
        }
        frame = requestAnimationFrame(step)
      }

      dirty = true
    }

    const finish = () => {
      cancelAnimationFrame(frame)
      handle.removeEventListener(
        'pointermove',
        move,
      )
      handle.removeEventListener(
        'pointerup',
        finish,
      )
      handle.removeEventListener(
        'pointercancel',
        finish,
      )
      const cached = read.current
      const picked = chosen.current

      if (!cached || !picked) {
        return
      }

      if (moved && dirty) {
        apply()
      }

      const final = chosen.current ?? picked

      if (moved) {
        commit(final)

        return
      }

      commit(edge === 'start' ? {
        a: Math.max(
          final.a - 1,
          0,
        ),
        b: final.b,
      } : {
        a: final.a,
        b: Math.min(
          final.b + 1,
          cached.words.length - 1,
        ),
      })
    }

    handle.addEventListener(
      'pointermove',
      move,
      PASSIVE,
    )
    handle.addEventListener(
      'pointerup',
      finish,
    )
    handle.addEventListener(
      'pointercancel',
      finish,
    )
  }

  return (
    <>
      <div
        ref={shade}
        className="pointer-events-none absolute inset-0 z-1"
        data-selection-shade
        aria-hidden="true"
      />
      <Handle
        ref={start}
        end={false}
        label="Selection start"
        grab={({
          event,
          lift,
        }) => grab({
          event,
          lift,
          edge: 'start',
        })}
      />
      <Handle
        ref={end}
        end
        label="Selection end"
        grab={({
          event,
          lift,
        }) => grab({
          event,
          lift,
          edge: 'end',
        })}
      />
      <Zone
        ref={startZone}
        edge="start"
        grab={({
          event,
          lift,
        }) => grab({
          event,
          lift,
          edge: 'start',
        })}
      />
      <Zone
        ref={endZone}
        edge="end"
        grab={({
          event,
          lift,
        }) => grab({
          event,
          lift,
          edge: 'end',
        })}
      />
      {copy && (
        <div
          ref={bar}
          className="touch-copy-bar absolute z-3 rounded-lg border border-gold-line bg-surface p-0.75 shadow-comment-pill"
          role="group"
          aria-label="Actions by selected text"
        >
          <Button
            className="min-h-9 gap-1.25 px-3 text-meta font-bold text-gold"
            onPointerDown={event => event.preventDefault()}
            onClick={() => copy({ text: mine.toString() })}
          >
            <Icon name="copy" size={ICON_SIZE.inline} />
            Copy
          </Button>
        </div>
      )}
    </>
  )
}
