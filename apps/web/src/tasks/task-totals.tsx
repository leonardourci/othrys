import type { TurnUse } from '#accounts/turn-uses.ts'
import type { Card } from '#tasks/model.ts'
import { tokens } from '#web-accounts/usage.tsx'
import { relativeTime } from './brief.ts'

function costLabel({ spend }: { spend: Card['spend'] }) {
  if (!spend) {
    return undefined
  }

  if (spend.cost === undefined) {
    return spend.costNotRecorded ? 'Cost not recorded' : undefined
  }

  const dollars = `$${spend.cost.toFixed(2)} worker cost`

  return spend.costNotRecorded ? `${dollars}, some sessions have no recorded cost` : dollars
}

function tokenLabel({ spend }: { spend: Card['spend'] }) {
  return spend?.total === undefined ? undefined : `${tokens({ count: spend.total })} tokens`
}

const USE_LABELS: Record<TurnUse, string> = {
  drawing: 'on drawings',
  computer: 'on computer use',
}

const useLabels = ({ spend }: { spend: Card['spend'] }) =>
  (Object.entries(spend?.uses ?? {}) as [TurnUse, number][]).map(([
    use,
    count,
  ]) => `${tokens({ count })} ${USE_LABELS[use]}`)

function timeLabel({
  card,
  now,
}: {
  card: Card
  now: number
}) {
  if (!card.createdAt) {
    return undefined
  }

  const end = card.doneAt ? Date.parse(card.doneAt) : now
  const elapsed = relativeTime({
    at: card.createdAt,
    now: end,
    compact: true,
  })
  const span = elapsed === 'now' ? 'under a minute' : elapsed

  return card.doneAt ? `Done in ${span}` : `Open for ${span}`
}

export function TaskTotals({
  card,
  now,
}: {
  card: Card
  now: number
}) {
  const facts = [
    costLabel({ spend: card.spend }),
    tokenLabel({ spend: card.spend }),
    ...useLabels({ spend: card.spend }),
    timeLabel({
      card,
      now,
    }),
  ].filter(Boolean)

  if (!facts.length) {
    return null
  }

  return <p className="card-totals m-0 text-meta text-muted">{facts.join(' · ')}</p>
}
