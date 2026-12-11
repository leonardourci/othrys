import type { Card } from '#tasks/model.ts'
import { Button } from '#web-shared/ui/controls.tsx'
import { Disclosure } from '#web-shared/ui/disclosure-control.tsx'
import type { Command } from '#web-app/connection.ts'

export function HiddenTasks({
  cards,
  connected,
  command,
  notify,
}: {
  cards: Card[]
  connected: boolean
  command: Command
  notify({ text }: { text: string }): void
}) {
  if (!cards.length) {
    return null
  }

  const unhide = async ({ card }: { card: Card }) => {
    try {
      await command({
        name: 'task',
        args: [
          'unhide',
          card.id,
          '--event-id',
          crypto.randomUUID(),
        ],
      })
    } catch (error) {
      notify({ text: (error as Error).message })
    }
  }

  return (
    <Disclosure className="hidden-tasks mt-2 px-1 text-muted" title={`Hidden (${cards.length})`}>
      <ul className="m-0 flex list-none flex-col gap-1 p-0">
        {cards.map(card => (
          <li key={card.id} className="flex items-center justify-between gap-2">
            <span className="min-w-0 text-ui wrap-anywhere">{card.title}</span>
            <Button
              className="shrink-0"
              variant="surface"
              aria-label={`Unhide ${card.title}`}
              disabled={!connected}
              onClick={() => unhide({ card })}
            >Unhide
            </Button>
          </li>
        ))}
      </ul>
    </Disclosure>
  )
}
