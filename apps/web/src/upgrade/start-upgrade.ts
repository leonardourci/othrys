import { UPGRADE_COMMAND } from '#upgrade/model.ts'
import type { Command } from '#web-connection/connection.ts'

export function useStartUpgrade({
  command,
  notify,
}: {
  command: Command
  notify({ text }: { text: string }): void
}) {
  return async () => {
    try {
      await command({
        name: 'titan',
        args: [
          'send',
          `--text=${UPGRADE_COMMAND}`,
          '--event-id',
          crypto.randomUUID(),
        ],
      })
    } catch (error) {
      notify({ text: (error as Error).message })
    }
  }
}
