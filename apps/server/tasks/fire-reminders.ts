import { mayRun } from '#pauses/gate.ts'
import { createHash, randomUUID } from 'node:crypto'
import type { TitanState } from '#store/model.ts'
import { titanConfig } from '#titan/config.ts'
import { titanEvent } from '#titan/titan.ts'
import type { TitanMessage } from '#titan/model.ts'
import { loadTitan } from '#store/store.ts'
import { withWriter } from '#store/writer.ts'
import { base } from '#cli/command-meta.ts'
import { reminderDeadline, reminderMessage } from './reminders.ts'

export async function fireReminders({
  titanId,
  at = new Date().toISOString(),
  state = loadTitan({ titanId }).state,
}: {
  titanId: string
  at?: string
  state?: TitanState
}): Promise<number> {
  const time = Date.parse(at)
  const deadline = reminderDeadline({ state })
  const scheduled = deadline !== undefined && deadline <= time

  if (!scheduled) {
    return 0
  }

  const id = `reminders:${randomUUID()}`
  const digest = createHash('sha256').update(id)
    .digest('hex')
  const receipt = await withWriter({
    titanId,
    transaction: {
      id,
      digest,
    },
    fn: ({ writer }) => {
      const recordReceipt = ({ fired }: { fired: number }) => {
        writer.append({
          event: {
            ...base({
              state: writer.state,
              meta: {
                at,
                actor: 'othrys',
                id,
              },
              cardId: '$all',
            }),
            type: 'apply.recorded',
            data: { digest },
          },
          effects: false,
        })

        return { fired }
      }

      const dueCards = Object.values(writer.state.cards).filter(card => {
        if (!mayRun({
          state: writer.state,
          card,
          account: null,
        })) {
          return false
        }

        const reminder = card.reminder

        const pending = reminder && (!reminder.dueAt || reminder.repeat)

        return pending && Date.parse(reminder.at) <= time
      })
      const lines: string[] = []
      const taskIds = new Set<string>()

      for (const card of dueCards) {
        const reminder = card.reminder

        if (!reminder) {
          continue
        }

        const text = reminderMessage({ card })
        let nextAt: string | null | undefined

        if (reminder.repeat) {
          const dueAt = Date.parse(reminder.at)
          const interval = reminder.repeat.everyMs
          const next = dueAt + (Math.floor((time - dueAt) / interval) + 1) * interval
          const nextDate = new Date(next)
          nextAt = Number.isFinite(nextDate.getTime()) ? nextDate.toISOString() : null
        }

        const decision = titanEvent({
          state: writer.state,
          meta: {
            at,
            actor: 'othrys',
            reason: text,
          },
          cardId: card.id,
          change: {
            type: 'task.reminder-due',
            data: {
              reminder: reminder.id,
              nextAt,
              grouped: true,
              message: {
                task: card.id,
                action: 'send',
                text,
                titan: titanConfig({ state: writer.state }).titan.id,
              },
            },
          },
        })

        if ('event' in decision) {
          writer.append({ event: decision.event })
          taskIds.add(card.id)

          lines.push(text)
        }
      }

      if (!lines.length) {
        return recordReceipt({ fired: 0 })
      }

      const message: Omit<TitanMessage, 'id' | 'at' | 'actor'> = {
        action: 'send',
        text: lines.join('\n'),
        titan: titanConfig({ state: writer.state }).titan.id,
      }

      if (taskIds.size === 1) {
        message.task = [...taskIds][0]
      }

      const posted = titanEvent({
        state: writer.state,
        meta: {
          at,
          actor: 'othrys',
        },
        cardId: '$titan',
        change: {
          type: 'titan.message',
          data: message,
        },
      })

      if ('event' in posted) {
        writer.append({ event: posted.event })
      }

      return recordReceipt({ fired: dueCards.length })
    },
  })

  if (typeof receipt.fired !== 'number') {
    throw new Error('Reminder batch has no delivery receipt')
  }

  return receipt.fired
}
