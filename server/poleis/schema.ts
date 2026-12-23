import { POLIS_NAME } from '#memory/owner-polis.ts'
import type { SettingSchema } from '#settings/schema.ts'
import { NAME } from '#workers/dispatch-check.ts'

type FromSchema<S> = S extends {
  type: 'object'
  properties: infer P
} ? { -readonly [K in keyof P]: FromSchema<P[K]> }
  : S extends {
    type: 'array'
    items: infer I
  } ? FromSchema<I>[]
    : S extends { type: 'string' } ? string
      : never

const HOME_OR_ABSOLUTE = /^(\/|~$|~\/)/

const POLIS_SCHEMA = {
  type: 'object',
  description: 'One polis',
  additionalProperties: false,
  required: [
    'folders',
    'accounts',
  ],
  properties: {
    folders: {
      type: 'array',
      description: 'Folders of the polis, absolute or under ~. Each covers everything inside it, and a folder belongs to one polis.',
      items: {
        type: 'string',
        pattern: HOME_OR_ABSOLUTE.source,
      },
      uniqueItems: true,
    },
    accounts: {
      type: 'array',
      description: 'The accounts agents in the polis may use, each registered under accounts. Their order means nothing.',
      minItems: 1,
      items: {
        type: 'string',
        pattern: NAME.source,
      },
      uniqueItems: true,
    },
  },
} as const satisfies SettingSchema

export type Polis = FromSchema<typeof POLIS_SCHEMA>

export const POLEIS_SCHEMA: SettingSchema = {
  type: 'object',
  description: 'Each polis by name, the same name as in titans.<id>.polis and memory/poleis/<polis>.md. Othrys checks these entries; starts do not use them yet.',
  propertyNames: {
    type: 'string',
    pattern: POLIS_NAME.source,
  },
  additionalProperties: POLIS_SCHEMA,
  requires: ['accounts.<account> registered, for each account a polis names'],
}
