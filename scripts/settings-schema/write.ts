import { writeFileSync } from 'node:fs'
import { schemaFile, schemaText } from '#settings/schema-file.ts'

writeFileSync(
  schemaFile(),
  schemaText(),
)
console.log(`Wrote ${schemaFile()}`)
