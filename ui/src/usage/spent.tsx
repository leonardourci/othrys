import { Disclosure } from '#web-shared/ui/disclosure-control.tsx'
import { tokens } from '#web-workers/usage.tsx'
import { Bar } from './plan-windows.tsx'
import type { HelperSpent } from './helper-spent.tsx'

type Cut = 'titans' | 'projects' | 'accounts'

interface SpentEntry {
  name: string
  label: string
  tokens: number
}

interface SpentItem extends SpentEntry {
  cached: number
  within: Partial<Record<Cut, SpentEntry[]>>
}

export type Spent = Record<Cut, SpentItem[]> & {
  tokens: number
  helper: HelperSpent
}

const TITLES: Record<Cut, string> = {
  titans: 'Titans',
  projects: 'Projects',
  accounts: 'Accounts',
}

const labelOf = ({ entry }: { entry: SpentEntry }) => {
  if (entry.name === '$titan') {
    return "Titan's own turns"
  }

  if (entry.name === '$helper') {
    return 'Routine helper'
  }

  return entry.label || 'Not recorded'
}

function Item({ item }: { item: SpentItem & { share: number } }) {
  const inner = Object.entries(item.within) as [Cut, SpentEntry[]][]

  return (
    <Disclosure
      leading
      className="usage-spent-item border-t border-subtle py-1.5 first:border-t-0"
      title={(
        <span className="grid grid-cols-content-action items-center gap-3">
          <span className="flex min-w-0 items-center gap-2">
            <b className="truncate">{labelOf({ entry: item })}</b>
          </span>
          <span className="flex items-center gap-2">
            <span className="w-24"><Bar used={item.share} label={`${labelOf({ entry: item })} relative to the largest`} tone="" /></span>
            <b className="tabular-nums">{tokens({ count: item.tokens })}</b>
          </span>
        </span>
      )}
    >
      <span className="usage-spent-split block pb-1.5 pl-3 text-meta text-muted tabular-nums">
        {tokens({ count: item.tokens - item.cached })} new
        {` · ${tokens({ count: item.cached })} cached re-reads`}
      </span>
      <span className="grid grid-cols-2 gap-x-4 gap-y-1 border-l-2 border-subtle pl-3 text-meta max-phone:grid-cols-1">
        {inner.map(([
          cut,
          entries,
        ]) => (
          <span key={cut} className="flex flex-col gap-0.5">
            <b>{TITLES[cut]}</b>
            {entries.map(entry => (
              <span key={entry.name} className="flex justify-between gap-2">
                <span className="truncate">{labelOf({ entry })}</span>
                <span className="tabular-nums">{tokens({ count: entry.tokens })}</span>
              </span>
            ))}
          </span>
        ))}
      </span>
    </Disclosure>
  )
}

export function SpentLists({ spent }: { spent: Spent }) {
  if (!spent.tokens) {
    return (
      <>
        <p className="usage-spent-empty text-ui text-muted">Nothing counted yet. Spending shows up when an agent finishes a turn.</p>
        <p className="usage-spent-partial text-meta text-muted">Claude sub-agents are not counted yet.</p>
      </>
    )
  }

  return (
    <>
      {(Object.keys(TITLES) as Cut[]).map(cut => {
        const items = spent[cut]
        const biggest = items[0]?.tokens ?? 1

        return (
          <Disclosure
            key={cut}
            open={cut === 'titans'}
            title={<b>{TITLES[cut]}</b>}
            className="usage-spent-cut"
            leading
          >
            {items.map(item => (
              <Item
                key={item.name}
                item={{
                  ...item,
                  share: Math.round(item.tokens / biggest * 100),
                }}
              />
            ))}
          </Disclosure>
        )
      })}
      <p className="usage-spent-partial text-meta text-muted">Counts include cached re-reads. Claude sub-agents are not counted yet.</p>
    </>
  )
}
