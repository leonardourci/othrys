import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { WIDTHS, type MadeFor, type Scheme, type Width } from '#drawings/model.ts'
import type { ChatDrafts } from '#web-chat/chat-drafts.ts'
import type { ChatComment } from '#web-chat/chat.ts'
import { ICON_SIZE, Icon } from '#web-shared/icons.tsx'
import { Button, Checkbox } from '#web-shared/ui/controls.tsx'
import { Popover } from '#web-shared/ui/popover.tsx'
import type { Base } from './drawing-bar.tsx'
import { knownChoice, markChoice, type ShownDrawing } from './drawing-notes.tsx'
import { placeFrom, words, type Place, type ShownPlace } from './drawing-page.tsx'

const ONLY_ITS_SCRIPTS = 'allow-scripts'
const LONGEST_CHECK_MS = 10_000
const FRAME_WIDTH = {
  computer: 'w-drawing-computer',
  phone: 'w-drawing-phone',
}
const WIDTH_NAME = {
  computer: 'Computer',
  phone: 'Phone',
}

interface Seen {
  width: Width
  pixels: number
}

interface Warning {
  key: string
  text: string
  place: Place
  seen: Seen[]
}

interface Found {
  kind?: unknown
  is?: unknown
  about?: unknown
  by?: unknown
  others?: unknown
  place?: unknown
}

const quoted = ({
  name,
  otherwise,
}: {
  name: unknown
  otherwise: string
}) => {
  const said = words({ value: name })

  return said ? `“${said}”` : otherwise
}

function warningText({
  kind,
  is,
  about,
  by,
  others,
}: Found): string | undefined {
  const one = quoted({
    name: about,
    otherwise: is === 'picture' ? 'A picture' : 'A part of the page',
  })
  const other = quoted({
    name: by,
    otherwise: 'another part',
  })

  if (kind === 'wide') {
    return `${one} is wider than the screen`
  }

  if (kind === 'cut') {
    return `${one} is cut off`
  }

  if (kind === 'collides') {
    return `${one} and ${other} lie on top of each other`
  }

  if (kind !== 'covered') {
    return undefined
  }

  return typeof others === 'number' && others > 0
    ? `${one} and ${others} more are covered by ${other}`
    : `${one} is covered by ${other}`
}

// The page is an agent's, so what it says is only ever shown as words, and only the owner sends them.
function warningsFrom({
  found,
  seen,
}: {
  found: unknown
  seen: Seen
}): Warning[] {
  return (Array.isArray(found) ? found as Found[] : []).flatMap(one => {
    const text = warningText({ ...one })
    const place = placeFrom({ value: one?.place })

    return text && place ? [
      {
        key: `othrys-warning:${text}:${place.selector}`,
        text,
        place,
        seen: [seen],
      },
    ] : []
  })
}

function together({ warnings }: { warnings: Warning[] }): Warning[] {
  const byKey = new Map<string, Warning>()

  for (const warning of warnings) {
    const known = byKey.get(warning.key)
    const seenElsewhere = known?.seen.filter(({ width }) => width !== warning.seen[0]?.width) ?? []
    byKey.set(
      warning.key,
      {
        ...warning,
        seen: [
          ...seenElsewhere,
          ...warning.seen,
        ],
      },
    )
  }

  return [...byKey.values()]
}

const seenOn = ({ seen }: { seen: Seen[] }) => seen.map(({
  width,
  pixels,
}) => `${WIDTH_NAME[width]}, ${pixels} px`).join(' · ')

// Looks at a copy of the page nobody sees, at each width after the other, so the page the owner reads never moves.
function DrawingCheck({
  address,
  scheme,
  done,
}: {
  address: string
  scheme: Scheme
  done({ warnings }: { warnings: Warning[] }): void
}) {
  const frame = useRef<HTMLIFrameElement>(null)
  const [
    found,
    setFound,
  ] = useState<Warning[][]>([])
  const width = WIDTHS[found.length] ?? WIDTHS.at(-1)!

  const hear = useEffectEvent(({
    source,
    data,
  }: MessageEvent) => {
    const said = source === frame.current?.contentWindow ? data?.othrysWarnings : undefined

    if (typeof said?.width !== 'number') {
      return
    }

    const next = [
      ...found,
      warningsFrom({
        found: said.found,
        seen: {
          width,
          pixels: said.width,
        },
      }),
    ]
    setFound(next)

    if (next.length === WIDTHS.length) {
      done({ warnings: together({ warnings: next.flat() }) })
    }
  })
  useEffect(
    () => {
      const controller = new AbortController()
      window.addEventListener(
        'message',
        event => hear(event),
        { signal: controller.signal },
      )

      return () => controller.abort()
    },
    [],
  )
  // A page the browser kept from before Othrys looked at drawings never answers.
  const giveUp = useEffectEvent(() => done({ warnings: together({ warnings: found.flat() }) }))
  useEffect(
    () => {
      const timer = setTimeout(
        () => giveUp(),
        LONGEST_CHECK_MS,
      )

      return () => clearTimeout(timer)
    },
    [],
  )
  // Nobody sees this copy, so a script in it that takes the focus gives it back.
  useEffect(
    () => {
      const controller = new AbortController()
      let focused = document.activeElement
      document.addEventListener(
        'focusin',
        ({ target }) => {
          if (target !== frame.current) {
            focused = target as Element
          }
        },
        { signal: controller.signal },
      )
      window.addEventListener(
        'blur',
        () => {
          if (document.activeElement === frame.current && focused instanceof HTMLElement) {
            focused.focus({ preventScroll: true })
          }
        },
        { signal: controller.signal },
      )

      return () => controller.abort()
    },
    [],
  )

  return (
    <div aria-hidden="true" className="pointer-events-none absolute inset-0 -z-1 overflow-hidden opacity-0">
      <iframe
        key={width}
        ref={frame}
        src={address}
        name={scheme}
        sandbox={ONLY_ITS_SCRIPTS}
        tabIndex={-1}
        data-drawing-check={width}
        className={`h-dvh border-0 ${FRAME_WIDTH[width]}`}
        onLoad={() => {
          // KEEP: the page has no origin of its own, so it can only be reached with '*'.
          frame.current?.contentWindow?.postMessage(
            { othrysCheck: true },
            '*',
          )
        }}
      />
    </div>
  )
}

function WarningList({
  warnings,
  picked,
  show,
  pick,
}: {
  warnings: Warning[]
  picked({ warning }: { warning: Warning }): boolean
  show({ warning }: { warning: Warning }): void
  pick({ warning }: { warning: Warning }): void
}) {
  return (
    <ul className="m-0 flex max-h-82.5 list-none flex-col gap-1 overflow-y-auto p-0">
      {warnings.map(warning => (
        <li key={warning.key} className="flex items-start gap-1">
          <Checkbox
            quiet
            label={`Send with your comments: ${warning.text}`}
            checked={picked({ warning })}
            toggle={() => pick({ warning })}
          />
          <Button
            className="min-w-0 flex-1 flex-col items-start gap-0.5 border-0 px-1.5 py-1 text-left whitespace-normal"
            onClick={() => show({ warning })}
          >
            <span className="wrap-anywhere">{warning.text}</span>
            <span className="text-meta text-muted">{seenOn({ seen: warning.seen })}</span>
          </Button>
        </li>
      ))}
    </ul>
  )
}

export function useDrawingWarnings({
  address,
  version,
  base,
  phone,
  drafts,
  comments,
  drawing,
  change,
}: {
  address?: string
  version: MadeFor
  base: Base
  phone: boolean
  drafts?: ChatDrafts
  comments: ChatComment[]
  drawing: ShownDrawing
  change({ base }: { base: Partial<Base> }): void
}) {
  const [
    opened,
    setOpened,
  ] = useState<string>()
  const [
    checked,
    setChecked,
  ] = useState<{
    address: string
    warnings: Warning[]
  }>()
  const [
    place,
    setPlace,
  ] = useState<ShownPlace>()
  const found = checked && checked.address === address ? checked.warnings : []
  const warnings = found.map(warning => ({
    ...warning,
    seen: warning.seen.filter(({ width }) => !version.onlyOn || width === version.onlyOn),
  })).filter(({ seen }) => seen.length > 0)
  const waitsForCheck = address && opened === address && checked?.address !== address

  const picked = ({ warning }: { warning: Warning }) => {
    const known = knownChoice({
      comments,
      drawing,
      key: warning.key,
    })?.drawing

    return known?.version === drawing.version && !!known.choice?.text
  }

  const show = ({ warning }: { warning: Warning }) => {
    const showsHere = warning.seen.some(({ width }) => width === base.width)

    if (!showsHere) {
      change({ base: { width: warning.seen[0]!.width } })
    }

    setPlace({
      ...warning.place,
      keepsPage: true,
      pressedAt: performance.now(),
    })
  }

  const pick = ({ warning }: { warning: Warning }) => {
    if (drafts) {
      markChoice({
        drafts,
        drawing,
        choice: {
          key: warning.key,
          text: picked({ warning }) ? '' : `${warning.text} (${seenOn({ seen: warning.seen })})`,
          place: warning.place,
        },
      })
    }
  }

  const label = warnings.length === 1 ? '1 thing looks broken' : `${warnings.length} things look broken`

  return {
    place,
    forgetPlace: () => setPlace(undefined),
    pageOpened: () => setOpened(address),
    control: warnings.length > 0 && (
      <Popover
        inline
        below
        align="end"
        label={label}
        trigger={(
          <>
            <Icon name="warning" size={ICON_SIZE.control} />
            {warnings.length}
          </>
        )}
      >
        {({ close }) => (
          <WarningList
            warnings={warnings}
            picked={picked}
            show={({ warning }) => {
              show({ warning })

              // On a phone the list lies over the place it just showed.
              if (phone) {
                close()
              }
            }}
            pick={pick}
          />
        )}
      </Popover>
    ),
    check: waitsForCheck ? (
      <DrawingCheck
        key={address}
        address={address}
        scheme={base.scheme}
        done={({ warnings: found }) => setChecked({
          address,
          warnings: found,
        })}
      />
    ) : null,
  }
}
