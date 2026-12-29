import { createHash } from 'node:crypto'
import { taskMention } from '#chat/mentions.ts'
import { applyDecision } from '#store/decision.ts'
import type { TitanState } from '#store/model.ts'
import { withWriter } from '#store/writer.ts'
import type { Card, TaskReminder } from '#tasks/model.ts'
import { titanEvent } from '#titan/titan.ts'
import { log } from '#diagnostics/diagnostics.ts'
import { saveSchedule } from './files.ts'
import { HOUR_MS, type Schedule } from './model.ts'
import { readSchedules } from './read.ts'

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
  at,
  repeat,
}: TaskReminder): Schedule['when'] {
  if (!repeat) {
    return {
      kind: 'once',
      at,
    }
  }

  return {
    kind: 'interval',
    firstAt: at,
    hours: Math.max(
      1,
      Math.round(repeat.everyMs / HOUR_MS),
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

async function moveBell({
  titanId,
  card,
  reminder,
  now,
}: {
  titanId: string
  card: Card
  reminder: TaskReminder
  now: number
}) {
  const id = scheduleId({ reminder })
  const moved = readSchedules({ deleted: true }).some(saved => saved.id === id)

  if (!moved) {
    saveSchedule({
      input: {
        id,
        titanId,
        title: card.title.trim() || 'Reminder',
        enabled: true,
        when: whenOf(reminder),
        action: {
          kind: 'reminder',
          text: textOf({
            card,
            reminder,
          }),
        },
      } satisfies Schedule,
      actor: 'othrys',
      // Saved as of its own time, a bell that came due while Othrys was stopped still rings once.
      now: Math.min(
        now,
        Date.parse(reminder.at),
      ),
      mostHours: Infinity,
    })
  }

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

    try {
      await moveBell({
        titanId,
        card,
        reminder,
        now,
      })
    } catch (error) {
      log({
        level: 'error',
        operation: 'schedules.move-bell',
        titanId,
        taskId: card.id,
        error,
      })
    }
  }
}
