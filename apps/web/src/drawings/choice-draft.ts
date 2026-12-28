import { CHOICE_REFERENCE, choiceReference, readChoice, type ChoiceSource } from '#drawings/choice-reference.ts'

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
  let found = false
  const updated = draft.replace(
    new RegExp(
      CHOICE_REFERENCE.source,
      'g',
    ),
    (
      raw: string,
      _label: string,
      _kind: string,
      value: string,
    ) => {
      const saved = readChoice({ href: `othrys-choice:${value}` })
      const same = saved?.task === source.task
        && saved.name === source.name
        && saved.key === source.key

      if (!same) {
        return raw
      }

      const next = found ? '' : replacement
      found = true

      return next
    },
  )

  if (found || !replacement) {
    return updated
  }

  return draft ? `${draft}\n${replacement}` : replacement
}
