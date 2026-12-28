import type { CardStatus } from '#tasks/card-status.ts'

const STATUS_COLORS: Record<string, string> = {
  'needs-you': 'text-gold',
  working: 'text-blue',
  done: 'text-green',
  finished: 'text-green',
  failed: 'text-red',
  blocked: 'text-red',
  error: 'text-red',
  paused: 'text-slate',
  waiting: 'text-slate',
}

export function statusColor({
  status,
  cancelled = false,
}: {
  status: CardStatus
  cancelled?: boolean
}): string {
  if (cancelled) {
    return 'text-muted'
  }

  if (status.kind === 'waiting' && status.waitingParty === 'owner') {
    return 'text-gold'
  }

  return STATUS_COLORS[status.kind] ?? 'text-muted'
}
