import { existsSync } from 'node:fs'
import type { SettingIssue } from '#settings/schema-check.ts'
import { expandHome } from '#store/paths.ts'
import { accountProblem } from '#accounts/dispatch-check.ts'
import type { Account } from '#accounts/dispatch-config.ts'

type Titans = Record<string, {
  folders?: string[]
  accounts?: string[]
}>

export const titanAccountIssues = ({
  titans,
  accounts,
}: {
  titans: Titans
  accounts: Record<string, Account>
}): SettingIssue[] => Object.entries(titans).flatMap(([
  id,
  titan,
]) => (titan.accounts ?? []).flatMap((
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
        'titans',
        id,
        'accounts',
        index,
      ],
      problem,
    },
  ] : []
}))

export const titanLimitWarnings = ({ titans }: { titans: Titans }): {
  titan: string
  problem: string
}[] => Object.entries(titans).flatMap(([
  id,
  {
    folders = [],
    accounts,
  },
]) => [
  ...folders.filter(folder => !existsSync(expandHome({ path: folder })))
    .map(folder => `folder ${folder} does not exist`),
  ...accounts?.length === 0 ? ['it has no account, so it starts nothing'] : [],
].map(problem => ({
  titan: id,
  problem,
})))
