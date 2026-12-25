import type { HelperSetting } from '#settings/model.ts'
import type { Command } from '#web-connection/connection.ts'
import { saveSharedSettings } from '#web-settings/shared-settings.ts'

export const helperForEveryTitan = ({
  titanIds,
  commandFor,
  notify,
}: {
  titanIds: string[]
  commandFor({ id }: { id: string }): Command
  notify({ text }: { text: string }): void
}) => ({ helper }: { helper: HelperSetting }) => {
  Promise.all(titanIds.map(id => saveSharedSettings({
    command: commandFor({ id }),
    patch: { helper },
    titanId: id,
  }))).catch(error => notify({ text: error instanceof Error ? error.message : String(error) }))
}
