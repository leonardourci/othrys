import { tokens } from '#oracle/query.ts'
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

// The keys a section's settings have in settings.json, the same list for the same section.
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
  .toLowerCase()

export function searchSettings({
  query,
  entries = SETTINGS_ENTRIES,
}: {
  query: string
  entries?: SettingEntry[]
}): SettingsMatch[] {
  const asked = tokens({ text: query })
  const searchable = entries.map(entry => ({
    entry,
    text: directText({ entry }),
  }))
  const terms = asked.filter(word => searchable.some(({ text }) => text.includes(word)))
  const keywords = asked.filter(word => !terms.includes(word))

  return searchable.flatMap(({
    entry,
    text,
  }) => {
    const matchesText = terms.every(word => text.includes(word))
    const matchesKeywords = keywords.every(word => entry.keywords
      .some(keyword => keyword.toLowerCase().startsWith(word)))

    return matchesText && matchesKeywords ? [
      {
        entry,
        terms,
      },
    ] : []
  })
}
