const NOTIFICATION_LATE_AFTER_MS = 5 * 60 * 1000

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
    return 'Waited for the morning'
  }

  if (!dueAt) {
    return undefined
  }

  const due = Date.parse(dueAt)

  if (!Number.isFinite(due) || now - due < NOTIFICATION_LATE_AFTER_MS) {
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
    return `Late, due ${time}`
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

  return `Late, due ${date} ${time}`
}
