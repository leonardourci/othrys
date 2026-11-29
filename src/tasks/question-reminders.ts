import type { TitanState } from '#app/model.ts'
import { askWording, openAsks } from './ask-state.ts'
import type { Ask, Card } from './model.ts'
import { liveTask } from './select.ts'
import { TITAN_CARD } from '#titan/identity.ts'
import { isCanonicalQuestion } from '#tasks/delivery/merge-questions.ts'

const QUESTION_REMINDER_MS = 4 * 60 * 60_000

export function questionReminder({
  state,
  card,
  ask,
  now,
  forReview = false,
}: {
  state: TitanState
  card: Card
  ask: Ask
  now: number
  forReview?: boolean
}) {
  const visible = card.id === TITAN_CARD || liveTask({ card })

  if (ask.audience !== 'owner' || ask.answered || ask.closed || ask.deferredUntil || !visible) {
    return undefined
  }

  if (!isCanonicalQuestion({
    state,
    card,
    ask,
  })) {
    return undefined
  }

  let key = `${card.id}:${ask.id}`

  if (ask.answerRound) {
    key += `:${ask.answerRound}`
  }

  const askedAt = Math.max(
    Date.parse(ask.reaskedAt ?? ask.at),
    Date.parse(ask.escalated?.at ?? ask.at),
  )
  const posted = state.questionReminders?.[key]
  const last = posted ?? state.titanReview?.reminders[key]
  const recent = last && now - Date.parse(last) < QUESTION_REMINDER_MS
  const postedSinceAsked = posted && Date.parse(posted) >= askedAt
  const reminded = recent || postedSinceAsked
  const dueAt = card.reminder?.dueAt
  const scheduled = dueAt && now - Date.parse(dueAt) < QUESTION_REMINDER_MS
  const overdue = now - askedAt >= QUESTION_REMINDER_MS

  if (!overdue || (!forReview && (reminded || scheduled))) {
    return undefined
  }

  return {
    task: card.id,
    key,
    detail: [
      `${ask.id}: ${askWording({ ask }).question}`,
      ask.url,
    ].filter(Boolean).join(' '),
  }
}

export function dueQuestionReminders({
  state,
  now,
}: {
  state: TitanState
  now: number
}) {
  return Object.values(state.cards).flatMap(card => openAsks({ card }).flatMap(ask => {
    const reminder = questionReminder({
      state,
      card,
      ask,
      now,
    })

    return reminder ? [reminder] : []
  }))
}
