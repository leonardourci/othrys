import { createHash } from 'node:crypto'
import { taskMention } from '#chat/mentions.ts'
import { applyDecision } from '#store/decision.ts'
import type { TitanState } from '#store/model.ts'
import { withWriter } from '#store/writer.ts'
import type { Card, TaskReminder } from '#tasks/model.ts'
import { titanEvent } from '#titan/titan.ts'
import { saveSchedule } from './files.ts'
import { HOUR_MS, type Schedule } from './model.ts'
import { MOST_HOURS } from './names.ts'

const SOON_MS = 1000
const UNTIL_WORDS = {
  'worker-started': 'its worker starts',
  'task-done': 'it is done',
}

// The same bell gets the same schedule, so a stop in the middle leaves no second one.
function scheduleId({ reminder }: { reminder: TaskReminder }): string {
  const hash = createHash('sha256').update(reminder.id)
    .digest('hex')

  return `${hash.slice(
    0,
    8,
  )}-${hash.slice(
    8,
    12,
  )}-4${hash.slice(
    13,
    16,
  )}-8${hash.slice(
    17,
    20,
  )}-${hash.slice(
    20,
    32,
  )}`
}

function whenOf({
  reminder,
  now,
}: {
  reminder: TaskReminder
  now: number
}): Schedule['when'] {
  const at = new Date(Math.max(
    Date.parse(reminder.at),
    now + SOON_MS,
  )).toISOString()

  if (!reminder.repeat) {
    return {
      kind: 'once',
      at,
    }
  }

  return {
    kind: 'interval',
    firstAt: at,
    hours: Math.min(
      MOST_HOURS,
      Math.max(
        1,
        Math.round(reminder.repeat.everyMs / HOUR_MS),
      ),
    ),
  }
}

function textOf({
  card,
  reminder,
}: {
  card: Card
  reminder: TaskReminder
}): string {
  const mention = taskMention({
    id: card.id,
    title: card.title,
  })
  const ends = reminder.repeat ? ` Turn this schedule off once ${UNTIL_WORDS[reminder.repeat.until]}.` : ''

  return `Look at ${mention}: its reminder is due.${ends}`
}

const waits = ({ reminder }: { reminder: TaskReminder }) => !reminder.dueAt || !!reminder.repeat

// Bells that hung on cards before schedules existed become messages to their Titan.
export async function moveSavedBells({
  titanId,
  state,
  now,
}: {
  titanId: string
  state: TitanState
  now: number
}): Promise<void> {
  for (const card of Object.values(state.cards)) {
    const { reminder } = card

    if (!reminder || !waits({ reminder })) {
      continue
    }

    saveSchedule({
      input: {
        id: scheduleId({ reminder }),
        titanId,
        title: card.title,
        enabled: true,
        when: whenOf({
          reminder,
          now,
        }),
        action: {
          kind: 'reminder',
          text: textOf({
            card,
            reminder,
          }),
        },
      } satisfies Schedule,
      actor: 'othrys',
      now,
    })
    await withWriter({
      titanId,
      fn: ({ writer }) => applyDecision({
        writer,
        decision: titanEvent({
          state: writer.state,
          cardId: card.id,
          meta: {
            id: `bell-moved:${reminder.id}`,
            at: new Date(now).toISOString(),
            actor: 'othrys',
          },
          change: {
            type: 'task.reminder',
            data: {
              before: reminder.at,
              after: null,
            },
          },
        }),
      }),
    })
  }
}
