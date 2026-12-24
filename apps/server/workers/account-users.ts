import type { Card } from '#tasks/model.ts'
import { TASK_MENTION, taskMention, taskMentions } from '#titan/mentions.ts'

const TASK_LIST = `${TASK_MENTION.source}(?:, ${TASK_MENTION.source})*`
const USERS = new RegExp(` · (Titan uses it|(?:Titan and )?\\d+ workers? uses? it)(?:: (${TASK_LIST}))?`)

export function accountUsers({
  titan,
  cards,
}: {
  titan: boolean
  cards: Card[]
}): string {
  if (!cards.length) {
    return ' · Titan uses it'
  }

  const workers = `${cards.length} ${cards.length === 1 ? 'worker' : 'workers'}`
  const verb = titan || cards.length > 1 ? 'use' : 'uses'
  const users = titan ? `Titan and ${workers}` : workers

  return ` · ${users} ${verb} it: ${cards.map(taskMention).join(', ')}`
}

export const withoutAccountUsers = ({ text }: { text: string }): string => text.replace(
  USERS,
  '',
)

export function splitAccountUsers({ text }: { text: string }) {
  const match = USERS.exec(text)
  const tasks = taskMentions({ text: match?.[2] ?? '' }).map(({ title }) => title)

  if (!match || !tasks.length) {
    return undefined
  }

  return {
    before: `${text.slice(
      0,
      match.index,
    )} · `,
    users: match[1]!,
    tasks,
    after: text.slice(match.index + match[0].length),
  }
}
