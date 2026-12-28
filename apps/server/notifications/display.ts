import policy from './display-policy.json' with { type: 'json' }

export function notificationTiming({
  dueAt,
  heldUntil,
  now,
  locale,
  timeZone,
}: {
  dueAt?: string
  heldUntil?: string
  now: number
  locale?: string
  timeZone?: string
}): string | undefined {
  if (heldUntil) {
    return policy.heldLabel
  }

  if (!dueAt) {
    return undefined
  }

  const due = Date.parse(dueAt)

  if (!Number.isFinite(due) || now - due < policy.lateAfterMs) {
    return undefined
  }

  const calendar = new Intl.DateTimeFormat(
    'en-CA',
    {
      timeZone,
      calendar: 'gregory',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    },
  )
  const time = new Intl.DateTimeFormat(
    locale,
    {
      timeZone,
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    },
  ).format(due)

  if (calendar.format(due) === calendar.format(now)) {
    return `${policy.latePrefix}${time}`
  }

  const date = new Intl.DateTimeFormat(
    locale,
    {
      timeZone,
      year: 'numeric',
      month: 'short',
      day: '2-digit',
    },
  ).format(due)

  return `${policy.latePrefix}${date} ${time}`
}
