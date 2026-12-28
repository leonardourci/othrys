import { choiceReference, readChoice, type ChoiceSource } from '#drawings/choice-reference.ts'
import { draftView } from '#web-chat/draft.ts'

export function setChoice({
  draft,
  source,
  title,
  text,
}: {
  draft: string
  source: ChoiceSource
  title: string
  text: string
}): string {
  const replacement = text ? choiceReference({
    source,
    title,
    text,
  }) : ''
  const choices = draftView({ text: draft }).chips.filter(chip => {
    if (chip.kind !== 'choice') {
      return false
    }

    const saved = readChoice({ href: `othrys-choice:${chip.value}` })

    return saved?.task === source.task && saved.name === source.name && saved.key === source.key
  })

  if (!choices.length) {
    return replacement ? [
      draft,
      replacement,
    ].filter(Boolean).join('\n') : draft
  }

  let updated = '', cursor = 0

  for (const [
    index,
    chip,
  ] of choices.entries()) {
    updated += draft.slice(
      cursor,
      chip.start,
    ) + (index === 0 ? replacement : '')
    cursor = chip.end
  }

  return updated + draft.slice(cursor)
}
