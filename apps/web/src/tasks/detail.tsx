import { useLinkRefresh } from './link-refresh.ts'
import { Prerequisites } from './prerequisites.tsx'
import { TaskActivity } from './task-activity.tsx'
import type { TitanState } from '#store/model.ts'
import type { Card } from '#tasks/model.ts'
import type { Command } from '#web-connection/connection.ts'

export function Detail({
  card,
  state,
  command,
  connected,
}: {
  card: Card
  state: TitanState
  command: Command
  connected: boolean
}) {
  useLinkRefresh({
    task: card.id,
    command,
    connected,
  })

  return (
    <section aria-label={`Details for ${card.title}`} className="detail relative mt-0.75 inline min-h-0 min-w-0 flex-none overflow-visible border-t border-line bg-transparent pt-2">
      <Prerequisites card={card} state={state} />
      <TaskActivity
        card={card}
        command={command}
        connected={connected}
      />
    </section>
  )
}
