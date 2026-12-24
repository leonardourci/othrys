import { join } from 'node:path'
import { OTHRYS_ROOT } from '#store/installation.ts'
import { SETTINGS_SCHEMA } from './schema.ts'

export const schemaFile = () => join(
  OTHRYS_ROOT,
  'settings.schema.json',
)

export const schemaText = () => `${JSON.stringify(
  SETTINGS_SCHEMA,
  null,
  2,
)}\n`
