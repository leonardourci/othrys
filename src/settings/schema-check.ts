import { isDeepStrictEqual } from 'node:util'
import type { SettingSchema } from './schema.ts'

const isObject = ({ value }: { value: unknown }) =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const typeOk = ({
  type,
  value,
}: {
  type: NonNullable<SettingSchema['type']>
  value: unknown
}) => {
  switch (type) {
    case 'object': return isObject({ value })
    case 'array': return Array.isArray(value)
    case 'integer': return Number.isSafeInteger(value)
    case 'number': return typeof value === 'number' && Number.isFinite(value)
    default: return typeof value === type
  }
}

// A key's place in the file, such as projects.app.repo.
const at = ({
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

// The first place a value breaks its schema, as "<path>: <what it takes>", for the keywords settings.schema.json uses.
export function schemaIssue({
  schema,
  value,
  path,
}: {
  schema: SettingSchema
  value: unknown
  path: string
}): string | undefined {
  if (schema.oneOf) {
    const fits = schema.oneOf.filter(option => !schemaIssue({
      schema: option,
      value,
      path,
    }))

    if (fits.length !== 1) {
      return `${path || 'settings.json'}: ${schema.description ?? 'takes one of its allowed forms'}`
    }
  }

  if (schema.type && !typeOk({
    type: schema.type,
    value,
  })) {
    return `${path || 'settings.json'}: takes ${TYPE_WORDS[schema.type]}`
  }

  if (schema.enum && !schema.enum.some(allowed => isDeepStrictEqual(
    allowed,
    value,
  ))) {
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
    if (schema.minLength !== undefined && value.trim().length < schema.minLength) {
      return `${path || 'settings.json'}: takes non-empty text`
    }

    if (schema.maxLength !== undefined && value.length > schema.maxLength) {
      return `${path || 'settings.json'}: takes at most ${schema.maxLength} characters`
    }

    if (schema.pattern && !new RegExp(schema.pattern).test(value)) {
      return `${path || 'settings.json'}: ${schema.description ?? `does not match ${schema.pattern}`}`
    }
  }

  if (Array.isArray(value)) {
    const distinct = new Set(value.map(item => JSON.stringify(item))).size

    if (schema.uniqueItems && distinct !== value.length) {
      return `${path || 'settings.json'}: takes each item once`
    }

    for (const [
      index,
      item,
    ] of value.entries()) {
      const issue = schema.items && schemaIssue({
        schema: schema.items,
        value: item,
        path: `${path}[${index}]`,
      })

      if (issue) {
        return issue
      }
    }
  }

  if (isObject({ value })) {
    const fields = value as Record<string, unknown>
    const missing = schema.required?.find(key => !Object.hasOwn(
      fields,
      key,
    ))

    if (missing) {
      return `${at({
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
        return `${at({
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
      const keyIssue = schema.propertyNames && schemaIssue({
        schema: schema.propertyNames,
        value: key,
        path: at({
          path,
          key,
        }),
      })

      if (keyIssue) {
        return keyIssue
      }

      if (!own && schema.additionalProperties === false) {
        return `${at({
          path,
          key,
        })}: is not a setting`
      }

      const issue = schemaIssue({
        schema: own ?? (schema.additionalProperties || {}),
        value: item,
        path: at({
          path,
          key,
        }),
      })

      if (issue) {
        return issue
      }
    }
  }

  return undefined
}
