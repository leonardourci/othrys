import { applyRuntimeStyle } from './runtime-style.ts'
import { FloatingPanel } from './floating-panel.tsx'
import type { RowMatch } from '#titan/suggestion-matches.ts'
import { useStableActions } from '#web-shared/stable.ts'
import { memo, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { Button } from './controls.tsx'
import { ICON_SIZE, Icon } from '#web-shared/icons.tsx'
import type { ReactNode } from 'react'

const ROWS_PER_SCROLL_STEP = 40
const ROWS_PAST_ACTIVE = 10
const EXCERPT_BEFORE = 48
const EXCERPT_LENGTH = 180
const PICKER_GUTTER = 8
const PICKER_MAX_HEIGHT = 320

type Range = RowMatch<unknown>['ranges'][number]

export interface PickerItem {
  key: string
  title: string
  detail: string
  // The folder around the item, shown beside its name.
  place?: string
  excerpt?: string
  icons?: string[]
  tone?: string
  group?: string
  badge?: ReactNode
  disabled?: boolean
}

function MatchedText({
  text,
  ranges,
}: {
  text: string
  ranges: Range[]
}) {
  if (!ranges.length) {
    return text
  }

  const parts: ReactNode[] = []
  let cursor = 0

  for (const {
    from,
    to,
  } of ranges) {
    parts.push(
      text.slice(
        cursor,
        from,
      ),
      <mark key={from}>{text.slice(
        from,
        to,
      )}
      </mark>,
    )
    cursor = to
  }

  parts.push(text.slice(cursor))

  return parts
}

function excerptAround({
  text,
  ranges,
}: {
  text: string
  ranges: Range[]
}) {
  const start = Math.max(
    0,
    (ranges[0]?.from ?? 0) - EXCERPT_BEFORE,
  )
  const end = start + EXCERPT_LENGTH
  const leading = start ? '…' : ''
  const shift = leading.length - start

  return {
    text: `${leading}${text.slice(
      start,
      end,
    )}${text.length > end ? '…' : ''}`,
    ranges: ranges.filter(range => range.from >= start && range.to <= end).map(range => ({
      from: range.from + shift,
      to: range.to + shift,
    })),
  }
}

function Place({ path }: { path: string }) {
  const last = path.lastIndexOf(
    '/',
    path.length - 2,
  ) + 1

  return (
    <span className="flex min-w-0 flex-1 overflow-hidden text-meta text-muted">
      <span className="truncate">{path.slice(
        0,
        last,
      )}
      </span>
      <span className="flex-none">{path.slice(last)}</span>
    </span>
  )
}

const sameRanges = ({
  a,
  b,
}: {
  a: Range[]
  b: Range[]
}) => a.length === b.length && a.every((
  range,
  index,
) => range.from === b[index].from && range.to === b[index].to)

interface RowProps {
  id: string
  match: RowMatch<PickerItem>
  active: boolean
  heading?: string
  choose({ item }: { item: PickerItem }): void
}

const sameRow = ({
  before,
  after,
}: {
  before: RowProps
  after: RowProps
}) => before.id === after.id && before.active === after.active && before.heading === after.heading
  && before.match.row === after.match.row && before.match.inFallback === after.match.inFallback
  && sameRanges({
    a: before.match.ranges,
    b: after.match.ranges,
  })

const PickerRow = memo(
  ({
    id,
    match,
    active,
    heading,
    choose,
  }: RowProps) => {
    const item = match.row.item
    const titleRanges = match.inFallback ? [] : match.ranges
    const fallbackText = match.inFallback ? match.row.fallback?.text : undefined
    const excerpt = fallbackText ?? item.excerpt
    const shown = excerpt === undefined ? undefined : excerptAround({
      text: excerpt,
      ranges: fallbackText === undefined ? [] : match.ranges,
    })

    return (
      <div>
        {heading && <span className="picker-group block px-2.5 pt-2 pb-1 text-meta text-muted">{heading}</span>}
        <Button
          id={id}
          role="option"
          aria-selected={active}
          className={`flex w-full flex-col items-stretch gap-1 p-2 text-left group-[.slash-menu]/suggestions:gap-3 group-[.slash-menu]/suggestions:[&>span]:flex-1 group-[.slash-menu]/suggestions:[&>span]:text-ui group-[.slash-menu]/suggestions:[&>span]:text-muted ${active ? 'active bg-hover' : ''}`}
          tabIndex={-1}
          disabled={item.disabled}
          onClick={() => choose({ item })}
        >
          <span className="mention-heading flex min-w-0 items-center gap-2 group-[.slash-menu]/suggestions:items-start group-[.slash-menu]/suggestions:[&_small]:mt-0.75 group-[.slash-menu]/suggestions:[&_small]:block [&>small]:max-w-option-meta [&>small]:min-w-0 [&>small]:shrink [&>small]:truncate [&>small]:text-meta [&>small]:text-muted">
            <span className={`mention-icon inline-flex text-(--column-color,currentColor) group-[.slash-menu]/suggestions:h-line group-[.slash-menu]/suggestions:items-center ${item.tone ?? ''}`}>
              {(item.icons ?? ['star']).map(icon => <Icon key={icon} name={icon} size={ICON_SIZE.inline} />)}
            </span>
            {item.badge && <span className="picker-project max-w-picker-badge min-w-0 flex-chip [&_.task-label]:text-meta">{item.badge}</span>}
            <strong className={item.place === undefined ? 'min-w-0 flex-1 wrap-anywhere' : 'truncate'}><MatchedText text={item.title} ranges={titleRanges} /></strong>
            {item.place !== undefined && <Place path={item.place} />}
            <small>{item.detail}</small>
          </span>
          {shown && <span className="mention-excerpt text-meta wrap-anywhere whitespace-normal text-muted group-[.slash-menu]/suggestions:truncate"><MatchedText {...shown} /></span>}
        </Button>
      </div>
    )
  },
  // eslint-disable-next-line othrys/object-params -- React owns memo's comparison signature.
  (
    before,
    after,
  ) => sameRow({
    before,
    after,
  }),
)

export function SuggestionPicker<T extends PickerItem>({
  id,
  matches,
  active,
  choose,
  anchor,
  label,
  loading = false,
  empty = 'Nothing in this Titan matches.',
  footer,
  className = '',
  inline = false,
}: {
  id: string
  anchor: RefObject<HTMLElement | null>
  matches: RowMatch<T>[]
  active: number
  choose({ item }: { item: T }): void
  label: string
  loading?: boolean
  empty?: string
  footer?: ReactNode
  className?: string
  inline?: boolean
}) {
  const [
    rendered,
    setRendered,
  ] = useState(ROWS_PER_SCROLL_STEP)
  const shown = Math.max(
    rendered,
    active + ROWS_PAST_ACTIVE,
  )
  const sentinel = useRef<HTMLDivElement>(null)
  const { chooseRow } = useStableActions({
    actions: { chooseRow: ({ item }: { item: PickerItem }) => choose({ item: item as T }) },
  })
  const root = useRef<HTMLDivElement>(null)
  useLayoutEffect(
    () => {
      const element = root.current
      const field = anchor.current

      if (!element || !field || inline) {
        return
      }

      element.showPopover()
      const viewport = window.visualViewport
      const composer = field.closest('.composer, .composer-compact') ?? field

      const position = () => {
        element.setAttribute(
          'data-positioning',
          '',
        )
        const fixedOriginInClient = element.getBoundingClientRect()
        element.removeAttribute('data-positioning')
        const fieldBounds = field.getBoundingClientRect()
        const fieldLeft = fieldBounds.left - fixedOriginInClient.left
        const composerTop = composer.getBoundingClientRect().top - fixedOriginInClient.top
        const viewportLeft = viewport?.offsetLeft ?? 0
        const viewportTop = viewport?.offsetTop ?? 0
        const viewportWidth = viewport?.width ?? innerWidth
        const viewportHeight = viewport?.height ?? innerHeight
        const viewportRight = viewportLeft + viewportWidth
        const viewportBottom = viewportTop + viewportHeight
        const anchorTop = Math.min(
          composerTop,
          viewportBottom,
        )
        const availableHeight = anchorTop - viewportTop
        const gutters = PICKER_GUTTER * 2
        applyRuntimeStyle({
          element,
          values: {
            width: Math.min(
              fieldBounds.width,
              Math.max(
                0,
                viewportWidth - gutters,
              ),
            ),
            maxHeight: Math.min(
              PICKER_MAX_HEIGHT,
              Math.max(
                0,
                availableHeight - PICKER_GUTTER,
              ),
            ),
          },
        })
        const panel = element.getBoundingClientRect()
        element.toggleAttribute(
          'data-outside-viewport',
          panel.height > availableHeight,
        )
        applyRuntimeStyle({
          element,
          values: {
            left: Math.max(
              viewportLeft + PICKER_GUTTER,
              Math.min(
                fieldLeft,
                viewportRight - panel.width - PICKER_GUTTER,
              ),
            ),
            top: anchorTop - panel.height,
          },
        })
      }

      position()
      const observer = new ResizeObserver(position)
      observer.observe(element)
      observer.observe(composer)

      if (field !== composer) {
        observer.observe(field)
      }

      const repositionOnScroll = ({ target }: Event) => {
        if (target instanceof Node && element.contains(target)) {
          return
        }

        position()
      }

      window.addEventListener(
        'resize',
        position,
      )
      viewport?.addEventListener(
        'resize',
        position,
      )
      viewport?.addEventListener(
        'scroll',
        position,
      )
      document.addEventListener(
        'scroll',
        repositionOnScroll,
        true,
      )

      return () => {
        observer.disconnect()
        window.removeEventListener(
          'resize',
          position,
        )
        viewport?.removeEventListener(
          'resize',
          position,
        )
        viewport?.removeEventListener(
          'scroll',
          position,
        )
        document.removeEventListener(
          'scroll',
          repositionOnScroll,
          true,
        )
      }
    },
    [
      anchor,
      inline,
    ],
  )
  useEffect(
    () => {
      document.getElementById(`${id}-${active}`)?.scrollIntoView({ block: 'nearest' })
    },
    [
      id,
      active,
    ],
  )

  const more = matches.length > shown
  useEffect(
    () => {
      const element = sentinel.current

      if (!more || !element) {
        return
      }

      const observer = new IntersectionObserver(
        entries => {
          if (entries.some(entry => entry.isIntersecting)) {
            setRendered(rows => rows + ROWS_PER_SCROLL_STEP)
          }
        },
        { root: root.current },
      )
      observer.observe(element)

      return () => observer.disconnect()
    },
    [
      more,
      shown,
    ],
  )

  const Panel = inline ? 'div' : FloatingPanel
  const frame = inline ? '' : 'z-8 rounded-panel border-gold-line! p-2.5 shadow-suggestions data-outside-viewport:invisible data-positioning:top-0! data-positioning:left-0!'

  return (
    <Panel
      ref={root}
      popover={inline ? undefined : 'manual'}
      className={`mention-menu group/suggestions max-h-80 overflow-y-auto ${frame} [&_mark]:rounded-sm [&_mark]:bg-comment-emphasis [&_mark]:p-0 [&_mark]:text-inherit [&_p]:text-meta [&_p]:text-muted ${className}`}
      // eslint-disable-next-line othrys/object-params -- React owns the pointer event signature.
      onMouseDown={event => event.preventDefault()}
    >
      <div id={id} role="listbox" aria-label={label}>
        {matches.slice(
          0,
          shown,
        ).map((
          match,
          index,
        ) => {
          const group = match.row.item.group
          const heading = group && group !== matches[index - 1]?.row.item.group ? group : undefined

          return (
            <PickerRow
              key={match.row.item.key}
              id={`${id}-${index}`}
              match={match}
              active={index === active}
              heading={heading}
              choose={chooseRow}
            />
          )
        })}
        {more && <div ref={sentinel} className="picker-more h-px" />}
      </div>
      {!matches.length && <p role="status">{loading ? 'Loading…' : empty}</p>}
      {footer}
    </Panel>
  )
}
