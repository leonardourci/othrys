export function nightClock({
  at,
  timeZone,
}: {
  at: string
  timeZone: string
}) {
  return new Intl.DateTimeFormat(
    'en-GB',
    {
      timeZone,
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    },
  ).format(new Date(at))
}
