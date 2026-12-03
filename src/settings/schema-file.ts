import { join } from 'node:path'
import { SETTINGS_SCHEMA } from './schema.ts'

export const schemaFile = () => join(
  import.meta.dirname,
  '..',
  '..',
  'settings.schema.json',
)

export const schemaText = () => `${JSON.stringify(
  SETTINGS_SCHEMA,
  null,
  2,
)}\n`
