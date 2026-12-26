import { existsSync } from 'node:fs'
import type { SettingIssue } from '#settings/schema-check.ts'
import { expandHome, within } from '#store/paths.ts'
import { accountProblem } from '#accounts/dispatch-check.ts'
import type { Account } from '#accounts/dispatch-config.ts'
import { realFolder } from './folders.ts'
import { POLIS_COLORS, POLIS_ICONS } from './looks.ts'
import { DEFAULT_POLIS } from '#memory/owner-polis.ts'
import type { Polis } from './schema.ts'

type Poleis = Record<string, Polis>

function accountIssues({
  poleis,
  accounts,
}: {
  poleis: Poleis
  accounts: Record<string, Account>
}): SettingIssue[] {
  return Object.entries(poleis).flatMap(([
    name,
    polis,
  ]) => {
    const path = [
      'poleis',
      name,
      'accounts',
    ]

    if (!polis.accounts.length) {
      return [
        {
          path,
          problem: 'needs at least one account',
        },
      ]
    }

    return polis.accounts.flatMap((
      account,
      index,
    ) => {
      const problem = accountProblem({
        name: account,
        accounts,
      })

      return problem ? [
        {
          path: [
            ...path,
            index,
          ],
          problem,
        },
      ] : []
    })
  })
}

function folderIssues({ poleis }: { poleis: Poleis }): SettingIssue[] {
  const listed = Object.entries(poleis).flatMap(([
    name,
    polis,
  ]) => polis.folders.map((
    folder,
    index,
  ) => ({
    name,
    folder,
    index,
    real: realFolder({ path: folder }),
  })))

  return listed.flatMap(inner => {
    const outer = listed.find(other => other.name !== inner.name && within({
      root: other.real,
      path: inner.real,
    }))

    if (!outer) {
      return []
    }

    const how = outer.real === inner.real ? 'is also a folder of' : `is inside ${outer.folder}, a folder of`

    return [
      {
        path: [
          'poleis',
          inner.name,
          'folders',
          inner.index,
        ],
        problem: `${inner.folder} ${how} polis ${outer.name}; a folder belongs to one polis`,
      },
    ]
  })
}

export function poleisIssues({
  poleis,
  accounts,
}: {
  poleis: Poleis
  accounts: Record<string, Account>
}): SettingIssue[] {
  return [
    ...accountIssues({
      poleis,
      accounts,
    }),
    ...folderIssues({ poleis }),
  ]
}

const lookProblem = ({
  field,
  value,
  known,
}: {
  field: 'icon' | 'color'
  value?: string
  known: readonly string[]
}): string[] => value === undefined || known.includes(value)
  ? []
  : [`${field} ${value} is not one the page has; use ${known.join(', ') || 'none yet'}`]

export const poleisWarnings = ({
  poleis,
  titans,
  projects,
}: {
  poleis: Poleis
  titans: Record<string, { polis?: string }>
  projects: Record<string, { poleis?: string[] }>
}): {
  polis: string
  problem: string
}[] => {
  const entries = Object.entries(poleis).flatMap(([
    name,
    {
      folders,
      icon,
      color,
    },
  ]) => [
    ...folders.filter(folder => !existsSync(expandHome({ path: folder })))
      .map(folder => `folder ${folder} does not exist`),
    ...lookProblem({
      field: 'icon',
      value: icon,
      known: POLIS_ICONS,
    }),
    ...lookProblem({
      field: 'color',
      value: color,
      known: POLIS_COLORS,
    }),
  ].map(problem => ({
    polis: name,
    problem,
  })))
  const missing = Object.entries(titans).flatMap(([
    id,
    { polis = DEFAULT_POLIS },
  ]) => poleis[polis] ? [] : [
    {
      polis,
      problem: `Titan ${id} is in polis ${polis}, which poleis does not have, so its tasks outside every polis start nothing`,
    },
  ])

  const unknown = Object.entries(projects).flatMap(([
    name,
    { poleis: attached = [] },
  ]) => attached.filter(polis => !poleis[polis]).map(polis => ({
    polis,
    problem: `project ${name} is attached to polis ${polis}, which poleis does not have`,
  })))

  return [
    ...entries,
    ...missing,
    ...unknown,
  ]
}
