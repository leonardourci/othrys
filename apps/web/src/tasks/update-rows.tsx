import type { ReactNode } from 'react'
import { CollapsibleText } from '#web-shared/ui/disclosure.tsx'
import { ICON_SIZE, Icon } from '#web-shared/icons.tsx'
import { Tooltip } from '#web-shared/ui/tooltip.tsx'
import { LINK_ICONS, LinkChip } from './card-links.tsx'
import type { TaskUpdate, UpdateKind } from '#tasks/updates.ts'

interface RowIcon {
  icon: string
  label: string
  tone: string
}

const PLAIN: RowIcon = {
  icon: 'summary',
  label: 'Update',
  tone: 'bg-raised text-muted',
}
const KINDS: Partial<Record<UpdateKind, RowIcon>> = {
  told: {
    icon: 'send',
    label: 'Titan told the worker',
    tone: 'bg-update-told text-blue',
  },
  status: {
    icon: 'agent',
    label: 'Worker update',
    tone: PLAIN.tone,
  },
  worker: {
    icon: 'agent',
    label: 'Worker',
    tone: PLAIN.tone,
  },
  report: {
    icon: 'send',
    label: 'Reported to Titan',
    tone: PLAIN.tone,
  },
  link: {
    icon: 'link',
    label: 'Link',
    tone: 'bg-update-link text-purple',
  },
  created: {
    icon: 'plus',
    label: 'Created',
    tone: PLAIN.tone,
  },
  renamed: {
    icon: 'renamed',
    label: 'Renamed',
    tone: PLAIN.tone,
  },
  done: {
    icon: 'done',
    label: 'Done',
    tone: 'bg-update-done text-green',
  },
}

const capitalized = ({ text }: { text: string }) => text.replace(
  /^./,
  letter => letter.toUpperCase(),
)

export const shortTime = ({ at }: { at: string }) => new Date(at).toLocaleString(
  [],
  {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  },
)

function UpdateTime({
  at,
  text,
}: {
  at: string
  text: string
}) {
  return (
    <Tooltip content={new Date(at).toLocaleString()}>
      <time dateTime={at} tabIndex={0}>{text}</time>
    </Tooltip>
  )
}

export function UpdateLine({
  icon,
  label,
  tone,
  at,
  time = shortTime({ at }),
  title,
  children,
}: RowIcon & {
  at: string
  time?: string
  title: ReactNode
  children?: ReactNode
}) {
  return (
    <div className="update-line grid grid-cols-update items-start gap-2 [&+.update-line]:mt-1.5">
      <Tooltip content={label}>
        <span className={`update-icon inline-flex size-5.5 items-center justify-center rounded-md ${tone}`} role="img" aria-label={label}><Icon name={icon} size={ICON_SIZE.inline} /></span>
      </Tooltip>
      <div className="update-main grid min-w-0 grid-cols-content-action items-baseline gap-x-2.5 gap-y-0.75 [&_time]:text-meta [&_time]:leading-5.5 [&_time]:whitespace-nowrap [&_time]:text-muted [&>.tooltip-anchor]:col-start-2 [&>.tooltip-anchor]:row-start-1 [&>.update-title]:col-start-1 [&>.update-title]:col-end-auto [&>.update-title]:row-start-1 [&>:not(.tooltip-anchor)]:col-span-full">
        <UpdateTime at={at} text={time} />
        <div className="update-title leading-5.5 font-bold wrap-anywhere [&_.card-link]:py-0 [&_.card-link]:align-update-icon [&_.card-link]:leading-4.5">{title}</div>
        {children}
      </div>
    </div>
  )
}

const linkIcon = ({ update }: { update: TaskUpdate }) => LINK_ICONS[update.link?.kind ?? ''] ?? 'paperclip'

function UpdateTitle({ update }: { update: TaskUpdate }) {
  return update.kind === 'link' && update.link
    ? <>{update.state} <LinkChip link={update.link} expanded={false} /></>
    : <>{capitalized({ text: update.state })}</>
}

export function UpdateEntry({ update }: { update: TaskUpdate }) {
  const shown = KINDS[update.kind] ?? PLAIN

  return (
    <UpdateLine
      {...shown}
      icon={update.kind === 'link' ? linkIcon({ update }) : shown.icon}
      at={update.at}
      title={<UpdateTitle update={update} />}
    >{update.note && <CollapsibleText text={update.note} />}
    </UpdateLine>
  )
}
