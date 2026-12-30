import { inform } from '#cli/command-notices.ts'
import { agentRequest, requestEnv } from '#cli/request-context.ts'
import { localAgentName, ownerActor } from '#titan/actors.ts'
import type { TitanState } from '#store/model.ts'
import { titanIds } from '#store/home-migration.ts'
import { loadTitan } from '#store/store.ts'
import { TitanError } from '#store/errors.ts'
import type { Card, OwnerAsk } from './model.ts'

export function ownerAsk({
  state,
  task,
  text,
  message,
  actor,
  at,
}: {
  state: TitanState
  task?: string
  text: string
  message?: string
  actor: string
  at: string
}): OwnerAsk {
  if (!text.trim() || text.length > 24000) {
    throw new TitanError({
      message: 'The owner ask needs 1 to 24000 characters',
      field: 'text',
      code: 'VALIDATION_ERROR',
    })
  }

  if (message) {
    const messagesOfEveryTitan = [
      state,
      ...titanIds().map(titanId => loadTitan({ titanId }).state),
    ].flatMap(({ titanMessages = [] }) => titanMessages)
    const source = messagesOfEveryTitan
      .find(entry => entry.id === message && ownerActor({ actor: entry.actor })
        && entry.text.includes(text))

    if (!source) {
      throw new TitanError({
        message: 'Quote the saved owner message exactly',
        field: 'message',
        code: 'ASK_SOURCE_MISMATCH',
      })
    }

    return {
      text,
      at: source.at,
      actor: source.actor,
      message: source.id,
    }
  }

  if (!ownerActor({ actor })) {
    inform({
      task,
      reason: 'Ask recorded without a saved owner message',
      clear: 'Review the saved owner request and its source message in the task UI.',
    })
  }

  return {
    text,
    at,
    actor,
  }
}

export function taskInstructions({ card }: { card: Card }): string {
  if (!card.ask?.length) {
    return card.brief ?? ''
  }

  const parts: string[] = []

  if (card.ask?.length) {
    parts.push(
      "Owner's ask:",
      ...card.ask.map(entry => `[${entry.at}] ${entry.text}`),
    )
  }

  if (card.brief?.trim()) {
    parts.push(
      "Titan's build instructions:",
      card.brief,
    )
  }

  return parts.join('\n\n')
}

export function requireOwnerRequest({
  state,
  actor,
  at,
  ask,
  message,
  reason,
}: {
  state: TitanState
  actor: string
  at: string
  ask?: string
  message?: string
  reason: string
}): OwnerAsk | undefined {
  const namesAgent = localAgentName({ actor }) !== undefined
    || localAgentName({ actor: requestEnv().OTHRYS_ACTOR }) !== undefined
  const fromAgent = agentRequest() || namesAgent || !ownerActor({ actor })

  if (!fromAgent) {
    return undefined
  }

  if (!ask || !message) {
    throw new TitanError({
      code: 'VALIDATION_ERROR',
      message: `${reason}: pass the owner’s exact words with --ask and that saved message’s ID with --message`,
    })
  }

  const source = ownerAsk({
    state,
    actor,
    at,
    text: ask,
    message,
  })

  if (localAgentName({ actor: source.actor }) !== undefined) {
    throw new TitanError({
      code: 'VALIDATION_ERROR',
      message: 'That message came from an agent, not from the owner',
    })
  }

  return source
}
