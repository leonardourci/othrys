import { existsSync } from 'node:fs'
import { expandHome, within } from '#store/paths.ts'
import { accountProblem } from '#workers/dispatch-check.ts'
import type { Account } from '#workers/dispatch-config.ts'
import { realFolder } from './folders.ts'
import type { Polis } from './schema.ts'

type Poleis = Record<string, Polis>

function accountIssue({
  poleis,
  accounts,
}: {
  poleis: Poleis
  accounts: Record<string, Account>
}): string | undefined {
  for (const [
    name,
    polis,
  ] of Object.entries(poleis)) {
    const path = `poleis.${name}.accounts`

    if (!polis.accounts.length) {
      return `${path}: needs at least one account`
    }

    for (const account of polis.accounts) {
      const problem = accountProblem({
        name: account,
        accounts,
      })

      if (problem) {
        return `${path}: ${problem}`
      }
    }
  }

  return undefined
}

function folderIssue({ poleis }: { poleis: Poleis }): string | undefined {
  const listed = Object.entries(poleis).flatMap(([
    name,
    polis,
  ]) => polis.folders.map(folder => ({
    name,
    folder,
    real: realFolder({ path: folder }),
  })))

  for (const inner of listed) {
    const outer = listed.find(other => other.name !== inner.name && within({
      root: other.real,
      path: inner.real,
    }))

    if (outer) {
      const how = outer.real === inner.real ? 'is also a folder of' : `is inside ${outer.folder}, a folder of`

      return `poleis.${inner.name}.folders: ${inner.folder} ${how} polis ${outer.name}; a folder belongs to one polis`
    }
  }

  return undefined
}

export function poleisIssue({
  poleis,
  accounts,
}: {
  poleis: Poleis
  accounts: Record<string, Account>
}): string | undefined {
  return accountIssue({
    poleis,
    accounts,
  }) ?? folderIssue({ poleis })
}

export const missingFolders = ({ poleis }: { poleis: Poleis }): {
  polis: string
  folder: string
}[] => Object.entries(poleis).flatMap(([
  polis,
  { folders },
]) => folders.filter(folder => !existsSync(expandHome({ path: folder })))
  .map(folder => ({
    polis,
    folder,
  })))
