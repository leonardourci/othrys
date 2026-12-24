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

type SettingPath = (string | number)[]

export interface SettingIssue {
  path: SettingPath
  problem: string
}

function issueText({
  path,
  problem,
}: SettingIssue): string {
  const field = path.map((
    key,
    index,
  ) => {
    if (typeof key === 'number') {
      return `[${key}]`
    }

    return index ? `.${key}` : key
  }).join('')

  return `${field || 'settings.json'}: ${problem}`
}

const TYPE_WORDS: Record<NonNullable<SettingSchema['type']>, string> = {
  object: 'an object',
  array: 'a list',
  string: 'text',
  integer: 'a whole number',
  number: 'a number',
  boolean: 'true or false',
}

export const issuesText = ({ issues }: { issues: SettingIssue[] }) => issues.map(issueText).join('; ')

interface SchemaCheck {
  schema: SettingSchema
  value: unknown
  path: SettingPath
}

function formIssues({
  options,
  value,
  path,
}: {
  options: SettingSchema[]
  value: unknown
  path: SettingPath
}): SettingIssue[] {
  const typed = options.filter(option => !option.type || matchesType({
    type: option.type,
    value,
  }))
  const formsWithRequiredKeys = typed.filter(option => option.required?.every(key => typeof value === 'object' && value !== null
    && Object.hasOwn(
      value,
      key,
    )))
  const matchingTypes = formsWithRequiredKeys.length ? formsWithRequiredKeys : typed
  const issues = matchingTypes.map(option => [
    ...schemaIssues({
      schema: option,
      value,
      path,
    }),
  ])

  if (issues.length === 1) {
    return issues[0]!
  }

  return issues.filter(found => !found.length).length === 1 ? [] : [
    {
      path,
      problem: 'takes one of its allowed forms',
    },
  ]
}

function scalarProblem({
  schema,
  value,
}: Pick<SchemaCheck, 'schema' | 'value'>): string | undefined {
  if (schema.type && !matchesType({
    type: schema.type,
    value,
  })) {
    return `takes ${TYPE_WORDS[schema.type]}`
  }

  if (schema.enum && !schema.enum.some(allowed => allowed === value)) {
    return `takes ${schema.enum.join(', ')}`
  }

  if (typeof value === 'number') {
    if (schema.minimum !== undefined && value < schema.minimum) {
      return `takes at least ${schema.minimum}`
    }

    if (schema.maximum !== undefined && value > schema.maximum) {
      return `takes at most ${schema.maximum}`
    }
  }

  if (typeof value === 'string') {
    const length = [...value].length

    if (schema.minLength !== undefined && length < schema.minLength) {
      return 'takes non-empty text'
    }

    if (schema.maxLength !== undefined && length > schema.maxLength) {
      return `takes at most ${schema.maxLength} characters`
    }

    if (schema.pattern && !new RegExp(schema.pattern).test(value)) {
      return `must match ${schema.pattern}`
    }
  }

  return undefined
}

function* listIssues({
  schema,
  value,
  path,
}: Omit<SchemaCheck, 'value'> & { value: unknown[] }): Generator<SettingIssue> {
  for (const [
    index,
    item,
  ] of value.entries()) {
    if (schema.items) {
      yield* schemaIssues({
        schema: schema.items,
        value: item,
        path: [
          ...path,
          index,
        ],
      })
    }
  }

  if (schema.uniqueItems && new Set(value).size !== value.length) {
    yield {
      path,
      problem: 'takes each item once',
    }
  }
}

function* fieldIssues({
  schema,
  fields,
  path,
}: Omit<SchemaCheck, 'value'> & { fields: Record<string, unknown> }): Generator<SettingIssue> {
  const isMissing = ({ key }: { key: string }) => !Object.hasOwn(
    fields,
    key,
  )

  for (const key of schema.required?.filter(key => isMissing({ key })) ?? []) {
    yield {
      path: [
        ...path,
        key,
      ],
      problem: 'is required',
    }
  }

  for (const [
    key,
    needed,
  ] of Object.entries(schema.dependentRequired ?? {})) {
    const absent = isMissing({ key }) ? undefined : needed.find(other => isMissing({ key: other }))

    if (absent) {
      yield {
        path: [
          ...path,
          key,
        ],
        problem: `needs ${absent}`,
      }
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
    const itemPath = [
      ...path,
      key,
    ]

    if (schema.propertyNames) {
      yield* schemaIssues({
        schema: schema.propertyNames,
        value: key,
        path: itemPath,
      })
    }

    const itemSchema = own ?? schema.additionalProperties

    if (itemSchema === false) {
      yield {
        path: itemPath,
        problem: 'is not a setting',
      }
    } else if (itemSchema && itemSchema !== true) {
      yield* schemaIssues({
        schema: itemSchema,
        value: item,
        path: itemPath,
      })
    }
  }
}

export function* schemaIssues({
  schema,
  value,
  path,
}: SchemaCheck): Generator<SettingIssue> {
  if (schema.oneOf) {
    const issues = formIssues({
      options: schema.oneOf,
      value,
      path,
    })

    if (issues.length) {
      yield* issues

      return
    }
  }

  const problem = scalarProblem({
    schema,
    value,
  })

  if (problem) {
    yield {
      path,
      problem,
    }

    return
  }

  if (Array.isArray(value)) {
    yield* listIssues({
      schema,
      value,
      path,
    })
  }

  if (isObject({ value })) {
    yield* fieldIssues({
      schema,
      fields: value as Record<string, unknown>,
      path,
    })
  }
}
