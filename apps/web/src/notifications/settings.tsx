import type { Command } from '#web-connection/connection.ts'

export function NotificationSettings({
  command,
  connected,
}: {
  command: Command
  connected: boolean
}) {
  void command; void connected

  return null
}
