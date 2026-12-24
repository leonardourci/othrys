// Gold marks work that needs the owner; a polis badge counts it in the polis's own color.
const TONES = {
  gold: 'bg-gold-fill text-gold-ink',
  polis: 'bg-polis font-bold text-surface',
}

export function WaitingCount({
  count,
  tone = 'gold',
}: {
  count: number
  tone?: keyof typeof TONES
}) {
  if (count <= 0) {
    return null
  }

  return <span className={`waiting-count inline-grid h-4.75 min-w-4.75 shrink-0 place-items-center rounded-full px-1 text-count whitespace-nowrap writing-horizontal ${TONES[tone]}`} aria-label={`${count} waiting for you`}>{count}</span>
}
