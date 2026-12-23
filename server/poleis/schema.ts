import { POLIS_NAME } from '#memory/owner-polis.ts'
import type { SettingSchema } from '#settings/schema.ts'
import { NAME } from '#workers/dispatch-check.ts'
import { POLIS_COLORS } from './looks.ts'

type FromSchema<S> = S extends {
  type: 'object'
  properties: infer P
  required: readonly (infer R)[]
} ? { -readonly [K in keyof P & R]: FromSchema<P[K]> }
  & { -readonly [K in Exclude<keyof P, R>]?: FromSchema<P[K]> }
  : S extends {
    type: 'array'
    items: infer I
  } ? FromSchema<I>[]
    : S extends { type: 'string' } ? string
      : never

// The polis of a Titan that names none.
export const DEFAULT_POLIS = 'shared'

const HOME_OR_ABSOLUTE = /^(\/|~$|~\/)/

const POLIS_SCHEMA = {
  type: 'object',
  description: 'One polis',
  additionalProperties: true,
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
    icon: {
      type: 'string',
      description: 'The icon the page shows for the polis; leave it out for none.',
      minLength: 1,
    },
    color: {
      type: 'string',
      description: `The color the page shows for the polis: ${POLIS_COLORS.join(', ')}.`,
      minLength: 1,
    },
  },
} as const satisfies SettingSchema

export type Polis = FromSchema<typeof POLIS_SCHEMA>

export const POLEIS_SCHEMA: SettingSchema = {
  type: 'object',
  description: 'Each polis by name, the same name as in titans.<id>.polis and memory/poleis/<polis>.md. A task’s folder decides its polis, and a folder no polis lists uses the polis of its Titan. With no poleis at all, every registered account may be used anywhere.',
  propertyNames: {
    type: 'string',
    pattern: POLIS_NAME.source,
  },
  additionalProperties: POLIS_SCHEMA,
  affects: ['which accounts new workers may start on'],
  requires: ['accounts.<account> registered, for each account a polis names'],
}
