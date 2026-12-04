import { inform } from '#core/command-notices.ts'
import { ownerActor } from '#core/actors.ts'
import type { TitanState } from '#core/model.ts'
import type { Meta } from '#core/command-meta.ts'
import { TitanError } from '#store/errors.ts'
import { titanEvent } from '#titan/titan.ts'
import { titanConfig } from '#titan/config.ts'
import { findCard } from './push-rules.ts'
import { askWording, openAsks, pendingAnswer } from './ask-state.ts'
import { reminderTime } from './time.ts'
import type { AnswerMessage } from './model.ts'
import type { TitanMessage } from '#titan/model.ts'

export function clarificationText({ text }: { text: string }): boolean {
  const value = text.trim()
  const shortRequest = /^(?:why|(?:please\s+)?(?:explain|clarify)|(?:can|could|would) you (?:please )?(?:explain|clarify)|help me understand|what do you mean|tell me more)[.!?]*$/i.test(value)
  const startsClarification = /^(?:why\b|(?:please\s+)?(?:explain|clarify)\b|(?:can|could|would) you (?:please )?(?:explain|clarify)\b|help me understand\b|what do you mean\b|tell me more\b)/i.test(value)

  return shortRequest || (value.endsWith('?') && startsClarification)
}

export const clarificationMessage = ({ message }: { message: Pick<TitanMessage, 'text' | 'discusses'> }) =>
  !!message.discusses || clarificationText({ text: message.text })

const STILL_NEEDED_TEXT = 'Still needed?'

const stillNeededContext = ({
  task,
  id,
  question,
}: {
  task: string
  id: string
  question: string
}) => [
  `The owner asks whether question ${id} on task ${task} is still needed: ${question}`,
  'Check the current state before you decide. This is not an answer.',
  `If it is moot, close it with \`othrys task close-question ${task} ${id} --reason "<why it no longer needs the owner>" --evidence "<what shows it>"\`.`,
  'If it still needs the owner, keep it open and tell the owner in one line why it still matters.',
].join(' ')

export function decideQuestionAction({
  state,
  ref,
  id,
  until,
  text,
  stillNeeded = false,
  fromMessage,
  meta,
}: {
  state: TitanState
  ref: string
  id: string
  until?: string
  text?: string
  stillNeeded?: boolean
  fromMessage?: string
  meta: Meta
}) {
  const card = findCard({
    state,
    ref,
  })
  const ask = openAsks({
    card,
    audience: 'owner',
  }).find(ask => ask.id === id)

  if (!ask) {
    throw new TitanError({
      code: 'ASK_CLOSED',
      message: 'This question is not waiting for the owner',
    })
  }

  let source: AnswerMessage | undefined

  if (fromMessage) {
    const message = state.titanMessages?.find(message => message.id === fromMessage)
    const askedAt = ask.reaskedAt ?? ask.escalated?.at ?? ask.at
    const newer = message && Date.parse(message.at) > Date.parse(askedAt)

    if (!message) {
      throw new TitanError({
        message: 'Saved message not found',
        code: 'NOT_FOUND',
      })
    }

    const ownerMessage = ownerActor({ actor: message.actor }) && message.action === 'send'

    if (ownerMessage && newer && !clarificationMessage({ message })) {
      source = {
        id: message.id,
        text: message.text,
        at: message.at,
      }
    } else {
      inform({
        task: card.id,
        reason: 'Deferred a question without a newer owner instruction',
        clear: `Review the deferral of question ${id} on task ${card.id} in the UI.`,
      })
    }
  }

  if (!ownerActor({ actor: meta.actor }) && !source) {
    inform({
      task: card.id,
      reason: 'Owner question deferred or discussed by an agent',
      clear: `Review the deferral of question ${id} on task ${card.id} in the UI.`,
    })
  }

  if (until !== undefined) {
    if (pendingAnswer({
      card,
      ask,
    })) {
      inform({
        task: card.id,
        reason: 'An answer is already being delivered while this question is deferred',
        clear: `Read tasks/${card.id}/task.log to inspect its delivery`,
      })
    }

    return titanEvent({
      state,
      cardId: card.id,
      meta,
      change: {
        type: 'task.ask.deferred',
        data: {
          ask: id,
          until: until === 'clear' ? null : reminderTime({
            when: until,
            now: meta.at,
          }),
          fromMessage: source,
        },
      },
    })
  }

  if (stillNeeded && text !== undefined) {
    throw new TitanError({
      code: 'VALIDATION_ERROR',
      message: 'Choose either --still-needed or --text',
    })
  }

  const discussion = stillNeeded ? STILL_NEEDED_TEXT : text?.trim()

  if (!discussion) {
    throw new TitanError({
      code: 'VALIDATION_ERROR',
      message: 'Discuss a question with --text or ask Titan to check it with --still-needed',
    })
  }

  return titanEvent({
    state,
    cardId: card.id,
    meta,
    change: {
      type: 'titan.message',
      data: {
        titan: titanConfig({ state }).titan.id,
        task: card.id,
        discusses: ask.id,
        action: 'send',
        text: discussion,
        context: stillNeeded ? stillNeededContext({
          task: card.id,
          id,
          question: askWording({ ask }).question,
        }) : `Clarification on question ${id}: ${ask.question}. The question remains open; this is not an answer.`,
      },
    },
  })
}
