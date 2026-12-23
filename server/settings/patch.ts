import { TitanError } from '#store/errors.ts'
import type { HelperSetting, Settings } from './model.ts'
import { GLOBAL_SCHEMA, TITAN_SCHEMA, type SettingSchema } from './schema.ts'
import { firstSchemaIssue } from './schema-check.ts'

const PATCH_SCHEMA: SettingSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    ...GLOBAL_SCHEMA,
    helper: TITAN_SCHEMA.helper,
    helperTurnMinutes: TITAN_SCHEMA.helperTurnMinutes,
    reviewMinutes: TITAN_SCHEMA.reviewMinutes,
  },
}

export function normalizeHelper({ helper }: { helper: HelperSetting }): HelperSetting {
  if (typeof helper === 'object' && !('models' in helper) && helper.fast === false) {
    const normalized = { ...helper }
    delete normalized.fast

    return normalized
  }

  return helper
}

export function patchSettings({
  current,
  input,
}: {
  current: Settings
  input: unknown
}): Settings {
  const issue = firstSchemaIssue({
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

  next.helper = normalizeHelper({ helper: next.helper })

  return next
}
