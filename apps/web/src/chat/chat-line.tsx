import { INSCRIBE_SKILL } from '#setup/skill-names.ts'
import { upgradeMilestoneIcon } from '#upgrade/model.ts'
import { namedVersions } from '#cli/version-name.ts'
import { isHeatLine } from '#machines/heat-text.ts'
import { isPolisWarning } from '#titan/polis-warning-text.ts'
import { ICON_SIZE, Icon } from '#web-shared/icons.tsx'
import { useTouch } from '#web-shared/screen.ts'
import { clock, fullTime, withDeviceTimes } from '#web-shared/time.ts'
import { Button } from '#web-shared/ui/controls.tsx'
import { Tooltip } from '#web-shared/ui/tooltip.tsx'
import { openMachineAt } from '#web-accounts/usage-open.ts'
import { skillIcon } from './skill-icons.ts'
import { splitAccountUsers } from '#accounts/account-users.ts'
import { cloneElement, type HTMLAttributes, type ReactElement, type ReactNode } from 'react'
import { TouchLineDetail } from './chat-line-touch.tsx'

export const POLIS_WARNING_ICON = 'warning'
const HEAT_ICON = 'temperature'

function milestoneIconName({ text }: { text: string }) {
  if (isPolisWarning({ text })) {
    return POLIS_WARNING_ICON
  }

  if (isHeatLine({ text })) {
    return HEAT_ICON
  }

  if (text === 'Inscribed') {
    return skillIcon({
      skill: {
        name: INSCRIBE_SKILL,
        builtin: true,
      },
    })
  }

  return upgradeMilestoneIcon({ text })
}

function MilestoneIcon({ text }: { text: string }) {
  const name = milestoneIconName({ text })

  return name ? <Icon name={name} size={ICON_SIZE.inline} /> : null
}

function MilestoneText({
  text,
  commit,
}: {
  text: string
  commit?: string
}) {
  if (!commit) {
    return <span>{text}</span>
  }

  return <Tooltip content={commit}><span tabIndex={0}>{text}</span></Tooltip>
}

function LineDetail({
  detail,
  children,
}: {
  detail: ReactNode
  children: ReactElement<HTMLAttributes<HTMLElement>>
}) {
  const touch = useTouch()

  return touch ? <TouchLineDetail detail={detail}>{children}</TouchLineDetail> : (
    <Tooltip asChild content={detail}>
      {cloneElement(
        children,
        { tabIndex: 0 },
      )}
    </Tooltip>
  )
}

function LineTime({ at }: { at: string }) {
  return (
    <LineDetail detail={fullTime({ at })}>
      <time dateTime={at}>{clock({ at })}</time>
    </LineDetail>
  )
}

function AccountUsers({
  users,
  tasks,
}: {
  users: string
  tasks: string[]
}) {
  const detail = (
    <>
      {`${users}:`}
      {tasks.map((
        title,
        index,
      ) => <span className="block" key={index}>{title}</span>)}
    </>
  )

  return <LineDetail detail={detail}><span>{users}</span></LineDetail>
}

function HeatText({
  text,
  at,
}: {
  text: string
  at: string
}) {
  return (
    <Button
      className="heat-line min-h-0 rounded-compact border-0 p-0 text-meta font-normal text-muted hover:underline"
      onClick={() => openMachineAt({ at })}
    >{text}
    </Button>
  )
}

export function ChatLine({
  text,
  at,
  commit,
  action,
  icon,
}: {
  text: string
  at?: string
  commit?: string
  action?(): void
  icon?: string
}) {
  const written = withDeviceTimes({ text: namedVersions({ text }) })
  const limit = splitAccountUsers({ text: written })
  const heatAt = isHeatLine({ text }) ? at : undefined
  const normalText = action
    ? <Button className="min-h-0 border-0 p-0 text-meta text-muted hover:underline" onClick={action}>{written}</Button>
    : <MilestoneText text={written} commit={commit} />
  const interactive = heatAt !== undefined || action !== undefined
  const shown = limit ? `${limit.before}${limit.users}${limit.after}` : written

  return (
    <div
      className="chat-divider mx-0 my-2.5 flex items-center gap-2.5 text-meta text-muted before:flex-1 before:border-t before:border-line before:content-empty after:flex-1 after:border-t after:border-line after:content-empty"
      role={interactive ? undefined : 'separator'}
      aria-label={interactive ? undefined : shown}
    >
      {icon ? <Icon name={icon} size={ICON_SIZE.inline} /> : <MilestoneIcon text={text} />}
      <span className="text-center">
        {limit
          ? <>{limit.before}<AccountUsers users={limit.users} tasks={limit.tasks} />{limit.after}</>
          : heatAt === undefined
            ? normalText
            : <HeatText text={shown} at={heatAt} />}
        {at && <>{' ·\u00a0'}<LineTime at={at} /></>}
      </span>
    </div>
  )
}
