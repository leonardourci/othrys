import { TitanError } from '#store/errors.ts'

export const MAX_FIELD_CHARACTERS = 32_000

export const field = ({
  body,
  name,
  optional = false,
  max = MAX_FIELD_CHARACTERS,
}: {
  body: Record<string, unknown>
  name: string
  optional?: boolean
  max?: number
}): string | undefined => {
  const value = body[name]

  if (value === undefined && optional) {
    return undefined
  }

  if (typeof value !== 'string' || !value.trim() || value.length > max) {
    throw new TitanError({
      message: `${name} must be a string of 1 to ${max} characters`,
      code: 'VALIDATION_ERROR',
    })
  }

  return value
}
