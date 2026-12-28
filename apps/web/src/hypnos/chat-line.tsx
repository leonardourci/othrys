import { nightMilestone } from '#hypnos/milestone-id.ts'
import { ChatLine } from '#web-chat/chat-line.tsx'
import { openMorning } from './open.ts'

export function NightChatLine({
  id,
  text,
  at,
  commit,
}: {
  id: string
  text: string
  at?: string
  commit?: string
}) {
  const milestone = nightMilestone({ id })
  const open = milestone?.ended ? () => openMorning({
    titanId: milestone.titanId,
    nightId: milestone.nightId,
  }) : undefined
  let icon: string | undefined

  if (milestone) {
    icon = milestone.ended ? 'hypnos-morning' : 'hypnos'
  }

  return (
    <ChatLine
      text={text}
      at={at}
      commit={commit}
      action={open}
      icon={icon}
    />
  )
}
