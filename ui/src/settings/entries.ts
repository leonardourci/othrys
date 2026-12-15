import { tokens } from '#oracle/query.ts'
import { GLOBAL_SCHEMA, SETTINGS_SCHEMA, TITAN_SCHEMA, type SettingSchema } from '#settings/schema.ts'
import { PAGE_WIDGETS, SETTINGS_SECTIONS, type PageNote } from '#settings/page-notes.ts'

export { SETTINGS_SECTIONS }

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

const entryOf = ({
  entry: [
    id,
    schema,
  ],
}: {
  entry: [string, SettingSchema]
}): SettingEntry[] => {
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
}

const SCHEMAS: Record<string, SettingSchema>[] = [
  GLOBAL_SCHEMA,
  TITAN_SCHEMA,
  SETTINGS_SCHEMA.properties ?? {},
  PAGE_WIDGETS,
]

export const SETTINGS_ENTRIES: SettingEntry[] = SCHEMAS
  .flatMap(schemas => Object.entries(schemas).flatMap(entry => entryOf({ entry })))
  .sort((
    a,
    b,
  ) => a.order - b.order)

export interface SettingsMatch {
  entry: SettingEntry
  terms: string[]
}

const directText = ({ entry }: { entry: SettingEntry }) => [
  entry.label,
  entry.description,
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
  const direct = new Set(asked
    .filter(word => entries.some(entry => directText({ entry }).includes(word))))

  return entries.flatMap(entry => {
    const text = directText({ entry })
    const found = asked.every(word => direct.has(word)
      ? text.includes(word)
      : entry.keywords.some(keyword => keyword.toLowerCase().startsWith(word)))

    return found ? [
      {
        entry,
        terms: asked.filter(word => direct.has(word)),
      },
    ] : []
  })
}
