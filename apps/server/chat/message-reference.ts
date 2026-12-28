export function messageReference({
  session,
  id,
  messageId,
}: {
  session: string
  id: string
  messageId?: string
}): string {
  const native = messageId ?? id

  return native.startsWith(`${session}:`) ? native : `${session}:${native}`
}
