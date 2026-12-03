import { join } from 'node:path'
import { SETTINGS_SCHEMA } from './schema.ts'

// The shipped settings.schema.json at the top of the Othrys checkout; src/ and dist/ sit at the same depth.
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
