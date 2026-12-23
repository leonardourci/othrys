import { asRecord } from '#core/command-validation.ts'
import { knownHarness } from '#workers/providers.ts'
import type { Candidate, Rule } from '#workers/dispatch-config.ts'
import { canonical, checkDispatch, patchChanges, pointer, type DispatchChange, type DispatchDocument, type DispatchIssue } from '#workers/dispatch-check.ts'

// Titan's own agent: Settings edits it under Titan's default agent, not in the workers' table.
export const TITAN_RULE = 'titan'

const CANDIDATE_FIELDS = [
  'model',
  'effort',
  'fast',
] as const

export type CandidateField = (typeof CANDIDATE_FIELDS)[number]

export type DraftRule = Rule & { name: string }

// The table edits rules as a list, so a rule keeps its row while it is renamed and two rules may share a name until fixed.
export type Draft = Omit<DispatchDocument, 'rules' | 'default'> & {
  rules: DraftRule[]
  default: Candidate[]
}

export type RuleAt = number | 'default'

const candidateList = ({ value }: { value: unknown }) => Array.isArray(value)
  && value.every(item => {
    const candidate = asRecord({ value: item })

    return knownHarness({ name: candidate?.harness }) !== undefined
  })

// An unsupported harness stays in JSON because model pickers require a known harness.
export function toDraft({ document }: { document: unknown }): Draft | undefined {
  const fields = asRecord({ value: document })
  const rules = fields?.rules === undefined ? {} : asRecord({ value: fields.rules })
  const listed = fields?.default ?? []

  if (!fields || !rules || !candidateList({ value: listed })) {
    return undefined
  }

  const list: Record<string, unknown>[] = Object.entries(rules).map(([
    name,
    rule,
  ]) => ({
    ...asRecord({ value: rule }),
    name,
  }))

  if (!list.every(rule => candidateList({ value: rule.candidates }))) {
    return undefined
  }

  return {
    ...fields,
    rules: list,
    default: listed,
  } as unknown as Draft
}

// The default list is optional, so the table never adds an empty one to a file without it.
export function documentOf({ draft }: { draft: Draft }): DispatchDocument {
  const {
    default: listed,
    ...rest
  } = draft
  const document: DispatchDocument = {
    ...rest,
    rules: Object.fromEntries(draft.rules.map(({
      name,
      ...rule
    }) => [
      name,
      rule,
    ])),
  }

  if (listed.length) {
    document.default = listed
  }

  return document
}

export function draftIssues({ draft }: { draft: Draft }): DispatchIssue[] {
  const names = draft.rules.map(rule => rule.name)
  const shared = [
    ...new Set(names.filter((
      name,
      index,
    ) => names.indexOf(name) < index)),
  ]

  return [
    ...shared.map(name => ({
      path: pointer({
        segments: [
          'rules',
          name,
        ],
      }),
      level: 'error' as const,
      problem: `two rules are named ${name}`,
    })),
    ...checkDispatch({ document: documentOf({ draft }) }),
  ]
}

// The JSON Merge Patch that turns before into after: a removed key is null, and a changed list is sent whole.
export function patchBetween({
  before,
  after,
}: {
  before: unknown
  after: unknown
}): Record<string, unknown> {
  const from = asRecord({ value: before }) ?? {}
  const to = asRecord({ value: after }) ?? {}
  const removed = Object.keys(from).filter(key => !Object.hasOwn(
    to,
    key,
  ))
    .map(key => [
      key,
      null,
    ])
  const changed = Object.entries(to).flatMap(([
    key,
    value,
  ]) => {
    const old = Object.hasOwn(
      from,
      key,
    ) ? from[key] : undefined

    if (asRecord({ value }) && asRecord({ value: old })) {
      const inner = patchBetween({
        before: old,
        after: value,
      })

      return Object.keys(inner).length ? [
        [
          key,
          inner,
        ],
      ] : []
    }

    return old === undefined || canonical({ value: old }) !== canonical({ value }) ? [
      [
        key,
        structuredClone(value),
      ],
    ] : []
  })

  return Object.fromEntries([
    ...removed,
    ...changed,
  ])
}

export const changesBetween = ({
  before,
  after,
}: {
  before: DispatchDocument
  after: unknown
}): DispatchChange[] => patchChanges({
  document: before,
  patch: patchBetween({
    before,
    after,
  }),
})

export function issuesAt({
  issues,
  segments,
  under = false,
}: {
  issues: DispatchIssue[]
  segments: string[]
  under?: boolean
}): DispatchIssue[] {
  const path = pointer({ segments })

  return issues.filter(issue => issue.path === path || (under && issue.path.startsWith(`${path}/`)))
}

export const ruleSegments = ({ name }: { name: string }) => name === 'default' ? ['default'] : [
  'rules',
  name,
  'candidates',
]

export function candidateMarks({
  saved,
  candidate,
  issues,
  segments,
}: {
  saved?: Candidate
  candidate: Candidate
  issues: DispatchIssue[]
  segments: string[]
}): Record<CandidateField, {
  changed: boolean
  invalid: boolean
}> {
  const invalid = ({ fields }: { fields: string[] }) => fields.some(field => issuesAt({
    issues,
    segments: [
      ...segments,
      field,
    ],
  }).some(issue => issue.level === 'error'))
  const changed = ({ fields }: { fields: (keyof Candidate)[] }) => !saved
    || fields.some(field => saved[field] !== candidate[field])

  return Object.fromEntries(CANDIDATE_FIELDS.map(field => {
    const fields: (keyof Candidate)[] = field === 'model' ? [
      'harness',
      'account',
      'model',
    ] : [field]

    return [
      field,
      {
        changed: changed({ fields }),
        invalid: invalid({ fields }),
      },
    ]
  })) as Record<CandidateField, {
    changed: boolean
    invalid: boolean
  }>
}

export function withCandidates({
  draft,
  rule,
  candidates,
}: {
  draft: Draft
  rule: RuleAt
  candidates: Candidate[]
}): Draft {
  if (rule === 'default') {
    return {
      ...draft,
      default: candidates,
    }
  }

  return withRule({
    draft,
    rule,
    change: { candidates },
  })
}

export function withRule({
  draft,
  rule,
  change,
}: {
  draft: Draft
  rule: number
  change: Partial<DraftRule>
}): Draft {
  return {
    ...draft,
    rules: draft.rules.map((
      item,
      index,
    ) => index === rule ? {
      ...item,
      ...change,
    } : item),
  }
}

const NEW_RULE = 'new-rule'

export function withNewRule({ draft }: { draft: Draft }): Draft {
  const taken = new Set(draft.rules.map(rule => rule.name))
  let name = NEW_RULE

  for (let count = 2; taken.has(name); count++) {
    name = `${NEW_RULE}-${count}`
  }

  return {
    ...draft,
    rules: [
      ...draft.rules,
      {
        name,
        when: '',
        candidates: [],
      },
    ],
  }
}

export function withoutRule({
  draft,
  rule,
}: {
  draft: Draft
  rule: number
}): Draft {
  return {
    ...draft,
    rules: draft.rules.filter((
      _,
      index,
    ) => index !== rule),
  }
}

export function parseDocument({ text }: { text: string }): {
  document?: unknown
  problem?: string
} {
  try {
    return { document: JSON.parse(text) as unknown }
  } catch (error) {
    return { problem: `not valid JSON: ${error instanceof Error ? error.message : String(error)}` }
  }
}

export const formatted = ({ document }: { document: unknown }) => JSON.stringify(
  document,
  null,
  2,
)
