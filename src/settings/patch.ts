import { TitanError } from '#store/errors.ts'
import type { Settings } from './model.ts'
import { GLOBAL_SCHEMA, TITAN_SCHEMA, type SettingSchema } from './schema.ts'
import { schemaIssue } from './schema-check.ts'

// Every key a settings patch may name, each checked as settings.schema.json describes it.
const PATCH_SCHEMA: SettingSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    ...GLOBAL_SCHEMA,
    helper: TITAN_SCHEMA.helper!,
    reviewMinutes: TITAN_SCHEMA.reviewMinutes!,
  },
}

export function patchSettings({
  current,
  input,
}: {
  current: Settings
  input: unknown
}): Settings {
  const issue = schemaIssue({
    schema: PATCH_SCHEMA,
    value: input,
    path: '',
  })

  if (issue) {
    throw new TitanError({
      message: `invalid setting ${issue}`,
      code: 'VALIDATION_ERROR',
    })
  }

  const next = {
    ...structuredClone(current),
    ...structuredClone(input as Partial<Settings>),
  }

  // Fast is off unless chosen, so only true is kept.
  if (typeof next.helper === 'object' && !next.helper.fast) {
    delete next.helper.fast
  }

  return next
}
