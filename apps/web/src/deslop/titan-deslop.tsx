import type { Command } from '#web-connection/connection.ts'
import { Switch } from '#web-shared/ui/controls.tsx'
import { SettingRow } from '#web-shared/ui/setting-row.tsx'
import { useDeslopOverview } from './deslop-overview.ts'

export function TitanDeslop({
  titanId,
  command,
  notify,
  connected,
}: {
  titanId: string
  command: Command
  notify({ text }: { text: string }): void
  connected: boolean
}) {
  const {
    overview,
    change,
  } = useDeslopOverview({
    command,
    notify,
    connected,
  })
  const on = overview?.titans.find(({ id }) => id === titanId)?.on ?? true

  return (
    <SettingRow
      icon="lint"
      label="Reviews with deslop"
      description="Workers of this Titan run deslop in the projects that use it. A task’s own choice wins."
    >
      <Switch
        label="Reviews with deslop"
        caption="Review"
        checked={on}
        disabled={!connected || !overview}
        onChange={({ value }) => change({
          args: [
            value ? '--on' : '--off',
            '--whole-titan',
          ],
        })}
      />
    </SettingRow>
  )
}
