import type { SettingSchema } from './schema.ts'

const isObject = ({ value }: { value: unknown }) =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const matchesType = ({
  type,
  value,
}: {
  type: NonNullable<SettingSchema['type']>
  value: unknown
}) => {
  switch (type) {
    case 'object': return isObject({ value })
    case 'array': return Array.isArray(value)
    case 'integer': return Number.isInteger(value)
    case 'number': return typeof value === 'number' && Number.isFinite(value)
    default: return typeof value === type
  }
}

const fieldPath = ({
  path,
  key,
}: {
  path: string
  key: string
}) => path ? `${path}.${key}` : key

const TYPE_WORDS: Record<NonNullable<SettingSchema['type']>, string> = {
  object: 'an object',
  array: 'a list',
  string: 'text',
  integer: 'a whole number',
  number: 'a number',
  boolean: 'true or false',
}

export function firstSchemaIssue({
  schema,
  value,
  path,
}: {
  schema: SettingSchema
  value: unknown
  path: string
}): string | undefined {
  if (schema.oneOf) {
    const typed = schema.oneOf.filter(option => !option.type || matchesType({
      type: option.type,
      value,
    }))
    const formsWithRequiredKeys = typed.filter(option => option.required?.every(key => typeof value === 'object' && value !== null
      && Object.hasOwn(
        value,
        key,
      )))
    const matchingTypes = formsWithRequiredKeys.length ? formsWithRequiredKeys : typed
    const issues = matchingTypes.map(option => firstSchemaIssue({
      schema: option,
      value,
      path,
    }))

    const soleIssue = matchingTypes.length === 1 ? issues[0] : undefined

    if (soleIssue) {
      return soleIssue
    }

    if (issues.filter(issue => issue === undefined).length !== 1) {
      return `${path || 'settings.json'}: takes one of its allowed forms`
    }
  }

  if (schema.type && !matchesType({
    type: schema.type,
    value,
  })) {
    return `${path || 'settings.json'}: takes ${TYPE_WORDS[schema.type]}`
  }

  if (schema.enum && !schema.enum.some(allowed => allowed === value)) {
    return `${path || 'settings.json'}: takes ${schema.enum.join(', ')}`
  }

  if (typeof value === 'number') {
    if (schema.minimum !== undefined && value < schema.minimum) {
      return `${path || 'settings.json'}: takes at least ${schema.minimum}`
    }

    if (schema.maximum !== undefined && value > schema.maximum) {
      return `${path || 'settings.json'}: takes at most ${schema.maximum}`
    }
  }

  if (typeof value === 'string') {
    const length = [...value].length

    if (schema.minLength !== undefined && length < schema.minLength) {
      return `${path || 'settings.json'}: takes non-empty text`
    }

    if (schema.maxLength !== undefined && length > schema.maxLength) {
      return `${path || 'settings.json'}: takes at most ${schema.maxLength} characters`
    }

    if (schema.pattern && !new RegExp(schema.pattern).test(value)) {
      return `${path || 'settings.json'}: must match ${schema.pattern}`
    }
  }

  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems) {
      return `${path || 'settings.json'}: takes at least ${schema.minItems} item(s)`
    }

    for (const [
      index,
      item,
    ] of value.entries()) {
      const issue = schema.items && firstSchemaIssue({
        schema: schema.items,
        value: item,
        path: `${path}[${index}]`,
      })

      if (issue) {
        return issue
      }
    }

    if (schema.uniqueItems && new Set(value).size !== value.length) {
      return `${path || 'settings.json'}: takes each item once`
    }
  }

  if (isObject({ value })) {
    const fields = value as Record<string, unknown>
    const missing = schema.required?.find(key => !Object.hasOwn(
      fields,
      key,
    ))

    if (missing) {
      return `${fieldPath({
        path,
        key: missing,
      })}: is required`
    }

    for (const [
      key,
      needed,
    ] of Object.entries(schema.dependentRequired ?? {})) {
      const absent = Object.hasOwn(
        fields,
        key,
      ) && needed.find(other => !Object.hasOwn(
        fields,
        other,
      ))

      if (absent) {
        return `${fieldPath({
          path,
          key,
        })}: needs ${absent}`
      }
    }

    for (const [
      key,
      item,
    ] of Object.entries(fields)) {
      const own = schema.properties && Object.hasOwn(
        schema.properties,
        key,
      ) ? schema.properties[key] : undefined
      const itemPath = fieldPath({
        path,
        key,
      })
      const keyIssue = schema.propertyNames && firstSchemaIssue({
        schema: schema.propertyNames,
        value: key,
        path: itemPath,
      })

      if (keyIssue) {
        return keyIssue
      }

      const itemSchema = own ?? schema.additionalProperties

      if (itemSchema === false) {
        return `${itemPath}: is not a setting`
      }

      if (!itemSchema || itemSchema === true) {
        continue
      }

      const issue = firstSchemaIssue({
        schema: itemSchema,
        value: item,
        path: itemPath,
      })

      if (issue) {
        return issue
      }
    }
  }

  return undefined
}
