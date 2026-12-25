import { tokens } from '#oracle/query.ts'
import { foldKeepingLength, placeInText, textWords, type TextWord } from '#titan/text-matches.ts'
import { GLOBAL_SCHEMA, SETTINGS_SCHEMA, TITAN_SCHEMA, type SettingSchema } from '#settings/schema.ts'
import type { PageNote } from '#settings/page-notes.ts'

export const SETTINGS_SECTIONS = SETTINGS_SCHEMA['x-sections']

export interface SettingEntry extends PageNote {
  id: string
  label: string
  description: string
  options: {
    value: string
    label: string
  }[]
  examples: string[]
}

const optionsOf = ({ schema }: { schema: SettingSchema }) => {
  const values = schema.enum ?? []

  return values.map(value => ({
    value,
    label: value.charAt(0).toUpperCase() + value.slice(1),
  }))
}

const entriesOf = ({
  schemas,
}: {
  schemas: Record<string, SettingSchema>
}): SettingEntry[] => Object.entries(schemas).flatMap(([
  id,
  schema,
]) => {
  const page = schema['x-page']

  if (!page || !schema.title || !schema.description) {
    return []
  }

  return [
    {
      ...page,
      id,
      label: schema.title,
      description: schema.description,
      options: optionsOf({ schema }),
      examples: schema.examples ?? [],
    },
  ]
})

const SCHEMAS: Record<string, SettingSchema>[] = [
  GLOBAL_SCHEMA,
  TITAN_SCHEMA,
  SETTINGS_SCHEMA.properties,
  SETTINGS_SCHEMA['x-widgets'],
]

export const SETTINGS_ENTRIES: SettingEntry[] = SCHEMAS
  .flatMap(schemas => entriesOf({ schemas }))
  .sort((
    a,
    b,
  ) => a.order - b.order)

const KEYS_IN_TEXT = new Map(SETTINGS_SECTIONS.map(({ id }) => [
  id as string,
  [
    id,
    ...SETTINGS_ENTRIES.filter(entry => entry.section === id).map(entry => entry.id),
  ],
]))

const NO_KEYS: string[] = []

export const keysInText = ({ section }: { section: string }) => KEYS_IN_TEXT.get(section) ?? NO_KEYS

export interface SettingsMatch {
  entry: SettingEntry
  terms: string[]
}

const sectionText = ({ id }: { id: SettingEntry['section'] }) => SETTINGS_SECTIONS
  .find(item => item.id === id)?.label ?? ''

const directText = ({ entry }: { entry: SettingEntry }) => [
  entry.label,
  entry.description,
  sectionText({ id: entry.section }),
  ...entry.options.map(({ label }) => label),
  ...entry.examples,
].join(' ')

const SEARCHED = SETTINGS_ENTRIES.map(entry => ({
  entry,
  folded: foldKeepingLength({ text: directText({ entry }) }),
}))

const entriesWith = ({ word }: { word: TextWord }) => new Set(SEARCHED
  .filter(({ folded }) => placeInText({
    folded,
    word,
  }))
  .map(({ entry }) => entry))

const isRelated = ({
  entry,
  word,
}: {
  entry: SettingEntry
  word: string
}) => entry.keywords.some(keyword => keyword.toLowerCase().startsWith(word))

export function searchSettings({ query }: { query: string }): SettingsMatch[] {
  const asked = textWords({ query: tokens({ text: query }).join(' ') }).map(word => ({
    word: word.folded,
    entries: entriesWith({ word }),
  }))
  const terms = asked.filter(({ entries }) => entries.size > 0).map(({ word }) => word)

  return SETTINGS_ENTRIES.filter(entry => asked.every(({
    word,
    entries,
  }) => entries.has(entry) || isRelated({
    entry,
    word,
  }))).map(entry => ({
    entry,
    terms,
  }))
}
