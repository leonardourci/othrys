import { tokens } from '#web-workers/usage.tsx'

interface HelperAccount {
  name: string
  tokens: number
  cost?: number
  models: {
    name: string
    tokens: number
  }[]
}

// What `othrys usage --period` returns under spent.helper.
export interface HelperSpent {
  tokens: number
  accounts: HelperAccount[]
}

const dollars = ({ cost }: { cost: number }) => `$${cost.toFixed(2)}`

export function HelperSpentBlock({ helper }: { helper: HelperSpent }) {
  if (!helper.tokens) {
    return null
  }

  const costs = helper.accounts.flatMap(account => account.cost === undefined ? [] : [account.cost])
  const cost = costs.length ? dollars({
    cost: costs.reduce(
      (
        sum,
        value,
      ) => sum + value,
      0,
    ),
  }) : 'not reported'

  return (
    <section className="usage-helper flex flex-col gap-1.5" aria-label="Routine helper">
      <h3 className="eyebrow">Routine helper</h3>
      <span className="flex gap-5">
        <span className="flex flex-col"><b className="text-pane tabular-nums">{tokens({ count: helper.tokens })}</b><span className="text-meta text-muted">tokens</span></span>
        <span className="flex flex-col"><b className="text-pane tabular-nums">{cost}</b><span className="text-meta text-muted">cost</span></span>
      </span>
      <ul className="flex flex-col">
        {helper.accounts.map(account => (
          <li key={account.name} className="usage-helper-account grid grid-cols-content-action items-center gap-2 border-t border-subtle py-1.5 first:border-t-0">
            <span className="flex flex-wrap items-center gap-1.5">
              <b className="font-mono">{account.name || 'Not recorded'}</b>
              {account.models.map(model => (
                <span key={model.name} className="rounded-md bg-raised px-2 py-0.5 text-meta">{model.name} <b className="tabular-nums">{tokens({ count: model.tokens })}</b></span>
              ))}
            </span>
            <span className="text-meta text-muted tabular-nums">{account.cost === undefined ? 'cost not reported' : dollars({ cost: account.cost })}</span>
          </li>
        ))}
      </ul>
    </section>
  )
}
