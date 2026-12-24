import { INSCRIBE_SKILL } from '#setup/skill-names.ts'
import { upgradeMilestoneIcon } from '#upgrade/model.ts'
import { namedVersions } from '#cli/version-name.ts'
import { isPolisWarning } from '#titan/polis-warning-text.ts'
import { ICON_SIZE, Icon } from '#web-shared/icons.tsx'
import { useTouch } from '#web-shared/screen.ts'
import { clock, fullTime, withDeviceTimes } from '#web-shared/time.ts'
import { Tooltip } from '#web-shared/ui/tooltip.tsx'
import { skillIcon } from './skill-icons.ts'
import { TouchLineTime } from './chat-line-touch.tsx'

export const POLIS_WARNING_ICON = 'warning'

function milestoneIconName({ text }: { text: string }) {
  if (isPolisWarning({ text })) {
    return POLIS_WARNING_ICON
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

function LineTime({ at }: { at: string }) {
  const touch = useTouch()

  return touch ? <TouchLineTime at={at} /> : (
    <Tooltip asChild content={fullTime({ at })}>
      <time dateTime={at} tabIndex={0}>{clock({ at })}</time>
    </Tooltip>
  )
}

export function ChatLine({
  text,
  at,
  commit,
}: {
  text: string
  at?: string
  commit?: string
}) {
  const shown = withDeviceTimes({ text: namedVersions({ text }) })

  return (
    <div
      className="chat-divider mx-0 my-2.5 flex items-center gap-2.5 text-meta text-muted before:flex-1 before:border-t before:border-line before:content-empty after:flex-1 after:border-t after:border-line after:content-empty"
      role="separator"
      aria-label={shown}
    >
      <MilestoneIcon text={text} />
      <span className="text-center">
        <MilestoneText text={shown} commit={commit} />
        {at && <>{' ·\u00a0'}<LineTime at={at} /></>}
      </span>
    </div>
  )
}
