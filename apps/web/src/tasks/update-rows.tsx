import { disclosureValue } from '#web-shared/ui/disclosure.ts'
import { DisclosureChevron } from '#web-shared/ui/disclosure-chevron.tsx'
import type { MouseEvent, ReactNode } from 'react'
import { Button } from '#web-shared/ui/controls.tsx'
import { CollapsibleText, Disclosure } from '#web-shared/ui/disclosure.tsx'
import { ICON_SIZE, Icon } from '#web-shared/icons.tsx'
import { Tooltip } from '#web-shared/ui/tooltip.tsx'
import { LINK_ICONS, LinkChip } from './card-links.tsx'
import type { TaskUpdate, UpdateKind } from '#tasks/updates.ts'
import type { UpdateGroup } from './task-updates.ts'

const KINDS: Record<UpdateKind, {
  icon: string
  label: string
}> = {
  ask: {
    icon: 'you',
    label: 'You asked',
  },
  titan: {
    icon: 'titan',
    label: 'Titan, from its chat reply',
  },
  told: {
    icon: 'send',
    label: 'Titan told the worker',
  },
  status: {
    icon: 'agent',
    label: 'Worker update',
  },
  worker: {
    icon: 'agent',
    label: 'Worker',
  },
  link: {
    icon: 'link',
    label: 'Link',
  },
  created: {
    icon: 'plus',
    label: 'Created',
  },
  moved: {
    icon: 'moved',
    label: 'Moved',
  },
  renamed: {
    icon: 'renamed',
    label: 'Renamed',
  },
  done: {
    icon: 'done',
    label: 'Done',
  },
  report: {
    icon: 'send',
    label: 'Reported to Titan',
  },
  plain: {
    icon: 'summary',
    label: 'Update',
  },
}

const stateLabel = ({ state }: { state: string }) =>
  state === 'paused' ? 'Worker note' : state === 'needs_you' ? 'Needs you' : state.replace(
    /^./,
    c => c.toUpperCase(),
  )

const shortTime = ({ at }: { at: string }) => new Date(at).toLocaleString(
  [],
  {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  },
)

function UpdateIcon({
  kind,
  icon = KINDS[kind].icon,
  label = KINDS[kind].label,
}: {
  kind: UpdateKind
  icon?: string
  label?: string
}) {
  const tones: Partial<Record<UpdateKind, string>> = {
    ask: 'bg-gold-wash text-gold',
    titan: 'bg-update-titan text-teal',
    told: 'bg-update-told text-blue',
    link: 'bg-update-link text-purple',
    done: 'bg-update-done text-green',
  }
  const appearance = tones[kind] ?? 'bg-raised text-muted'

  return (
    <Tooltip content={label}>
      <span className={`update-icon update-icon-${kind} inline-flex size-5.5 items-center justify-center rounded-md ${appearance}`} role="img" aria-label={label}><Icon name={icon} size={ICON_SIZE.inline} /></span>
    </Tooltip>
  )
}

// A folded row's summary holds the time as plain text: a summary takes no focusable content.
function UpdateTime({
  at,
  plain,
}: {
  at: string
  plain?: boolean
}) {
  const time = <time dateTime={at} tabIndex={plain ? undefined : 0}>{shortTime({ at })}</time>

  return plain ? time : <Tooltip content={new Date(at).toLocaleString()}>{time}</Tooltip>
}

function UpdateLine({
  kind,
  icon,
  label,
  at,
  plain,
  title,
  children,
}: {
  kind: UpdateKind
  icon?: string
  label?: string
  at?: string
  plain?: boolean
  title?: ReactNode
  children?: ReactNode
}) {
  return (
    <div className="update-line grid grid-cols-update items-start gap-2 [&+.update-line]:mt-1.5">
      <UpdateIcon kind={kind} icon={icon} label={label} />
      <div className="update-main grid min-w-0 grid-cols-content-action items-baseline gap-x-2.5 gap-y-0.75 [&_time]:text-meta [&_time]:leading-5.5 [&_time]:whitespace-nowrap [&_time]:text-muted [&>.update-title]:col-start-1 [&>.update-title]:col-end-auto [&>.update-title]:row-start-1 [&>:is(time,.tooltip-anchor)]:col-start-2 [&>:is(time,.tooltip-anchor)]:row-start-1 [&>:not(time,.tooltip-anchor)]:col-span-full">
        {at && <UpdateTime at={at} plain={plain} />}
        {title && <div className="update-title leading-5.5 font-bold wrap-anywhere [&_.card-link]:py-0 [&_.card-link]:align-update-icon [&_.card-link]:leading-4.5">{title}</div>}
        {children}
      </div>
    </div>
  )
}

const linkIcon = ({ update }: { update: TaskUpdate }) => LINK_ICONS[update.link?.kind ?? ''] ?? 'paperclip'

function UpdateTitle({ update }: { update: TaskUpdate }) {
  return update.kind === 'link' && update.link
    ? <>{update.state} <LinkChip link={update.link} expanded={false} /></>
    : <>{stateLabel({ state: update.state })}</>
}

function UpdateText({ update }: { update: TaskUpdate }) {
  return update.note ? <CollapsibleText text={update.note} /> : null
}

export function UpdateEntry({
  update,
}: {
  update: TaskUpdate
}) {
  if (update.kind === 'report') {
    return (
      <Disclosure
        className="update-fold report-fold [&>.disclosure-body]:grid [&>.disclosure-body]:gap-1.5 [&>.disclosure-body]:pt-1.5 [&>.disclosure-body]:pl-7.5 [&>summary]:pr-0 [&>summary>.disclosure-chevron]:hidden"
        title={({ open }) => (
          <UpdateLine
            kind="report"
            at={update.at}
            plain
            title={(
              <>
                <span>{update.state}</span>
                <span className="update-fold-chevron ml-1 inline-flex h-3.5 align-update-chevron text-muted" aria-hidden="true">
                  <DisclosureChevron expanded={open} size={ICON_SIZE.inline} />
                </span>
              </>
            )}
          />
        )}
      >
        <UpdateText update={update} />
      </Disclosure>
    )
  }

  return (
    <UpdateLine
      kind={update.kind}
      icon={update.kind === 'link' ? linkIcon({ update }) : undefined}
      at={update.at}
      title={<UpdateTitle update={update} />}
    ><UpdateText update={update} />
    </UpdateLine>
  )
}

function GroupHeading({
  group,
  open,
  controls,
  toggle,
}: {
  group: UpdateGroup
  open: boolean
  controls: string
  toggle(): void
}) {
  const workers = group.type === 'workers'
  const states = [...new Set(group.updates.map(update => stateLabel({ state: update.state })))].join(', ')

  return (
    <Button
      className="update-group-toggle block w-full p-0 text-left whitespace-normal"
      aria-expanded={open}
      aria-controls={controls}
      onClick={toggle}
    >
      <UpdateLine
        kind={workers ? 'status' : 'renamed'}
        label={workers ? 'Worker updates' : 'Card changes'}
        at={group.updates.at(-1)!.at}
        plain
        title={(
          <>{group.updates.length} {workers ? 'worker updates' : 'card changes'} <span className="update-states text-meta font-normal text-muted">{states}</span>
            <span className="update-fold-chevron ml-1 inline-flex h-3.5 align-update-chevron text-muted" aria-hidden="true"><DisclosureChevron expanded={open} size={ICON_SIZE.inline} /></span>
          </>
        )}
      />
    </Button>
  )
}

// A click anywhere in an expandable row opens or closes all of it, never the card; selecting text does neither.
function toggleRow({ event }: { event: MouseEvent<HTMLLIElement> }) {
  const row = event.currentTarget
  const folds = [...row.querySelectorAll<HTMLDetailsElement>('details.update-fold')]
  const more = [...row.querySelectorAll<HTMLButtonElement>('.show-more')]

  if (!folds.length && !more.length) {
    return
  }

  event.stopPropagation()

  if (window.getSelection()?.toString() || (event.target instanceof Element && event.target.closest('a, button, summary'))) {
    return
  }

  const expanded = ({ button }: { button: HTMLButtonElement }) => button.getAttribute('aria-expanded') === 'true'
  const open = folds.length
    ? folds.some(fold => fold.open)
    : more.some(button => expanded({ button }))
  folds.forEach(fold => {
    fold.open = disclosureValue({
      current: open,
      opened: true,
      closed: false,
    })
  })
  // Opening a fold shows its text clamped; closing a row also closes any text opened in it.
  const toggled = more.filter(button => open
    ? expanded({ button })
    : !folds.length && !expanded({ button }))
  toggled.forEach(button => button.click())
}

export function UpdateRow({
  update,
  group,
  index,
  prefix,
  open,
  toggle,
}: {
  update: TaskUpdate
  group: UpdateGroup
  index: number
  prefix: string
  open: boolean
  toggle(): void
}) {
  const folded = group.type === 'workers' || group.type === 'changes'
  const heading = index === 0 && folded
  const groupId = group.updates[0]!.id

  return (
    <li
      className={`update-row border-b border-subtle px-1 py-2 transition-colors duration-base ease-ui skip-offscreen-row first:pt-1.5 last:border-b-0 motion-reduce:transition-none hover:[&_.update-fold-chevron]:text-ink [&.update-group-continuation]:pt-0 [&.update-group-moment.update-group-continuation_.update-icon]:hidden [&.update-group-moment.update-group-continuation_.update-main]:col-start-2 [&.update-group-moment.update-group-continuation_.update-main>.tooltip-anchor:has(time)]:hidden hover:[&:has(.update-fold,.update-group-toggle,.show-more)]:rounded-md hover:[&:has(.update-fold,.update-group-toggle,.show-more)]:bg-hover/55 [&:is(.update-group-workers,.update-group-changes)>.update-entry]:pt-1.5 [&:is(.update-group-workers,.update-group-changes)>.update-entry]:pl-7.5 [&:not([data-update-group-end]):not(:has(.update-group-toggle[aria-expanded=false]))]:border-b-0 [.card_.task-updates_&]:py-1.25 update-group-${group.type}${index ? ' update-group-continuation' : ''}`}
      data-update={update.id}
      data-update-group={groupId}
      data-update-group-end={index === group.updates.length - 1 || undefined}
      hidden={folded && !open && index > 0}
      onClick={event => {
        if (!folded) {
          return toggleRow({ event })
        }

        event.stopPropagation()

        if (!window.getSelection()?.toString() && !(event.target instanceof Element && event.target.closest('a, button, summary'))) {
          toggle()
        }
      }}
    >
      <div hidden={!heading}>
        {heading && (
          <GroupHeading
            group={group}
            open={open}
            controls={group.updates.map(update => `${prefix}:${update.id}`).join(' ')}
            toggle={toggle}
          />
        )}
      </div>
      <div id={`${prefix}:${update.id}`} className="update-entry " hidden={folded && !open}>
        <UpdateEntry update={update} />
      </div>
    </li>
  )
}
