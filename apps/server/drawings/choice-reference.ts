import { decodeValue, reference, referencePattern } from '#chat/mentions.ts'

export interface ChoiceSource {
  task: string
  name: string
  version: number
  key: string
}

const CHOICE_VALUE = String.raw`[\w%~.-]+/[\w%~.-]+/[\w%~.-]+/[\w%~.-]+`
const SOURCE = new RegExp(`^othrys-choice:(${CHOICE_VALUE})$`)
export const CHOICE_REFERENCE = referencePattern({
  kinds: 'choice',
  value: CHOICE_VALUE,
})

export function readChoice({ href }: { href: string }): ChoiceSource | undefined {
  const match = SOURCE.exec(href)

  if (!match) {
    return undefined
  }

  const [
    task,
    name,
    number,
    key,
  ] = match[1]!.split('/').map(value => decodeValue({ value }))
  const version = Number(number)

  if (!task || !name || !key || !number || !/^[1-9]\d*$/.test(number) || !Number.isSafeInteger(version)) {
    return undefined
  }

  return {
    task,
    name,
    version,
    key,
  }
}

export function choiceReference({
  source,
  title,
  text,
}: {
  source: ChoiceSource
  title: string
  text: string
}): string {
  return reference({
    kind: 'choice',
    value: [
      source.task,
      source.name,
      String(source.version),
      source.key,
    ],
    label: `${text} · ${title} · v${source.version}`,
  })
}
