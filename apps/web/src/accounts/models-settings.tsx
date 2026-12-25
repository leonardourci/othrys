import type { Command } from '#web-connection/connection.ts'
import type { Harness } from '#accounts/dispatch-config.ts'
import type { HelperSetting, Settings } from '#settings/model.ts'
import { AccountsAndLevels } from './accounts-and-levels.tsx'
import { HelperRow } from './helper-row.tsx'
import { useLevels } from './use-levels.ts'

const SECTION = 'border-t border-line px-5 py-3 first:border-t-0 max-phone:px-3.5'

export function ModelsSettings({
  command,
  connected,
  settings,
  saveHelper,
  notify,
  addProvider,
}: {
  command: Command
  connected: boolean
  settings: Settings
  saveHelper({ helper }: { helper: HelperSetting }): void
  notify({ text }: { text: string }): void
  addProvider?: Harness
}) {
  const {
    document,
    effective,
    saveHelper: saveSharedHelper,
  } = useLevels({
    command,
    notify,
  })
  const sharedHelper = document?.helper

  return (
    <div className="models-settings flex flex-col">
      <AccountsAndLevels
        command={command}
        connected={connected}
        notify={notify}
        addProvider={addProvider}
        sectionClass={SECTION}
      />
      <section className={SECTION} aria-label="Routine helper">
        <HelperRow
          helper={sharedHelper ?? settings.helper}
          onlyList={sharedHelper !== undefined}
          effective={effective}
          command={command}
          connected={connected}
          save={sharedHelper === undefined ? saveHelper : saveSharedHelper}
        />
      </section>
    </div>
  )
}
