import { tokens } from '#oracle/query.ts'
import { GLOBAL_SCHEMA, SETTINGS_SCHEMA, TITAN_SCHEMA, type SettingSchema } from '#settings/schema.ts'
import { PAGE_WIDGETS, SETTINGS_SECTIONS } from '#settings/page-notes.ts'

export { SETTINGS_SECTIONS }

export interface SettingEntry {
  id: string
  section: string
  label: string
  description: string
  icon: string
  // Names the custom control that draws it; none means a plain row.
  widget?: string
  // What the control offers, so searching for "dark" finds Theme.
  values: string[]
  // Words that only widen a search word matching nothing directly, so "bigger" finds the text sizes.
  related: string[]
  order: number
}

const capitalized = ({ value }: { value: string }) => `${value[0]?.toUpperCase()}${value.slice(1)}`

const valuesOf = ({ schema }: { schema: SettingSchema }) => schema.examples
  ?? [
    ...schema.enum ?? [],
    ...schema.oneOf?.flatMap(option => option.enum ?? []) ?? [],
  ].map(value => capitalized({ value }))

export const optionsOf = ({ id }: { id: string }) => (SETTINGS_ENTRIES.find(entry => entry.id === id)?.values ?? [])
  .map(label => ({
    value: label.toLowerCase(),
    label,
  }))

const entryOf = ([
  id,
  schema,
]: [string, SettingSchema,
]): SettingEntry[] => {
  const page = schema['x-page']

  return page && schema.title && schema.description ? [
    {
      id,
      section: page.section,
      label: schema.title,
      description: schema.description,
      icon: page.icon,
      widget: page.widget,
      values: valuesOf({ schema }),
      related: page.keywords,
      order: page.order,
    },
  ] : []
}

// Every setting the Settings page shows, drawn from settings.schema.json's titles, descriptions and notes.
const SCHEMAS: Record<string, SettingSchema>[] = [
  GLOBAL_SCHEMA,
  TITAN_SCHEMA,
  SETTINGS_SCHEMA.properties ?? {},
  PAGE_WIDGETS,
]

export const SETTINGS_ENTRIES: SettingEntry[] = SCHEMAS.flatMap(schemas => Object.entries(schemas).flatMap(entryOf))
  .sort((
    a,
    b,
  ) => a.order - b.order)

export interface SettingsMatch {
  entry: SettingEntry
  // The query words found directly, for highlighting.
  terms: string[]
}

const directText = ({ entry }: { entry: SettingEntry }) => [
  entry.label,
  entry.description,
  ...entry.values,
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
      : entry.related.some(related => related.startsWith(word)))

    return found ? [
      {
        entry,
        terms: asked.filter(word => direct.has(word)),
      },
    ] : []
  })
}
