import type { Command } from '#web-app/connection.ts'
import type { EffectiveDispatch } from '#workers/dispatch-config.ts'
import type { HelperSetting } from '#settings/model.ts'
import { ICON_SIZE, Icon } from '#web-shared/icons.tsx'
import { IconButton } from '#web-shared/ui/icon-button.tsx'
import { providerFor } from '#web-workers/account-model-picker.tsx'
import { LevelEffortPicker } from './effort-picker.tsx'
import { AddModelChip } from './level-row.tsx'
import { shortModel } from './model-chip.tsx'
import { runOrder } from './run-order.ts'

const CHIP = 'inline-flex min-w-0 items-center gap-1 rounded-full border border-line bg-raised py-0.5 pr-0.5 pl-2 text-meta'

// The routine helper is a row like a level: its name, one line, its effort and its model. Settings hold one
// choice today, so the + replaces it and the x goes back to Automatic.
export function HelperRow({
  helper,
  effective,
  command,
  connected,
  save,
}: {
  helper: HelperSetting
  effective?: EffectiveDispatch
  command: Command
  connected: boolean
  save({ helper }: { helper: HelperSetting }): void
}) {
  const chosen = typeof helper === 'object' ? helper : undefined
  const provider = chosen && providerFor({ harness: chosen.harness })
  const account = chosen && runOrder({
    effective,
    candidate: chosen,
  })[0]
  const automatic = helper === 'auto' ? 'Automatic' : 'Off'

  return (
    <div className="helper-row grid grid-cols-level gap-x-3 gap-y-1.5 max-phone:grid-cols-1" data-level="helper">
      <span className="flex flex-col items-start gap-0.5 max-phone:flex-row max-phone:items-center max-phone:gap-2.5">
        <span className="inline-flex items-center gap-1.75">
          <Icon name="helper" size={ICON_SIZE.inline} />
          <b className="font-mono text-meta tracking-eyebrow uppercase">Routine helper</b>
        </span>
        {chosen?.effort && (
          <LevelEffortPicker
            command={command}
            connected={connected}
            label="Effort for the routine helper"
            effort={chosen.effort}
            models={[chosen]}
            change={({ effort }) => save({
              helper: {
                ...chosen,
                effort,
              },
            })}
          />
        )}
      </span>
      <span className="text-meta text-muted">Runs Titan’s routine wakes on a cheaper model.</span>
      <span className="col-span-full flex flex-wrap items-center gap-1.5" aria-label="Routine helper model">
        {chosen && provider ? (
          <span className={CHIP}>
            <Icon name={provider.icon} size={ICON_SIZE.badge} />
            <span className="truncate font-mono">{shortModel({ model: chosen.model })}</span>
            {account && <span className="truncate text-muted">{account}</span>}
            <IconButton
              size="compact"
              icon="close"
              iconSize={ICON_SIZE.badge}
              label="Go back to Automatic"
              onClick={() => save({ helper: 'auto' })}
            />
          </span>
        ) : <span className={`${CHIP} border-dashed pr-2 text-muted`}>{automatic}</span>}
        <AddModelChip
          effective={effective}
          command={command}
          connected={connected}
          label="Choose the routine helper’s model"
          add={({ candidate }) => save({ helper: candidate })}
        />
      </span>
    </div>
  )
}
