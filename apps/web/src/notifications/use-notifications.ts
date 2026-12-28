import type { useTitan } from '#web-connection/connection.ts'

type Connection = ReturnType<typeof useTitan>

export function useNotifications({
  connection,
  notify,
}: {
  connection: Pick<Connection, 'connected' | 'navigation' | 'command' | 'commandFor' | 'navigate'>
  notify({ text }: { text: string }): void
}) {
  void connection; void notify
}
