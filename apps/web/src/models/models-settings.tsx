import type { Command } from '#web-app/connection.ts'
import type { Harness } from '#workers/dispatch-config.ts'
import type { HelperSetting, Settings } from '#settings/model.ts'
import { useTitanDispatch } from '#web-workers/heads-dispatch.ts'
import { AccountsAndLevels } from './accounts-and-levels.tsx'
import { HelperRow } from './helper-row.tsx'
import { useAccountReadings } from './use-account-readings.ts'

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
  const readings = useAccountReadings({ command })
  const { effective } = useTitanDispatch({ command })

  return (
    <div className="models-settings flex flex-col">
      <AccountsAndLevels
        command={command}
        connected={connected}
        accounts={readings.accounts}
        error={readings.error}
        notify={notify}
        addProvider={addProvider}
        sectionClass={SECTION}
      />
      <section className={SECTION} aria-label="Routine helper">
        <HelperRow
          helper={settings.helper}
          effective={effective}
          command={command}
          connected={connected}
          save={saveHelper}
        />
      </section>
    </div>
  )
}
