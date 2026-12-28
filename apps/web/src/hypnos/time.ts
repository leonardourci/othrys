export function nextWakeDay({
  time,
  current,
}: {
  time: string
  current: string
}) {
  return time > current ? 'today' : 'tomorrow'
}
