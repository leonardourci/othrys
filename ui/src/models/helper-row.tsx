import type { Command } from '#web-app/connection.ts'
import type { EffectiveDispatch } from '#workers/dispatch-config.ts'
import type { HelperModels, HelperSetting } from '#settings/model.ts'
import type { AgentConfig } from '#workers/model.ts'
import { ICON_SIZE, Icon } from '#web-shared/icons.tsx'
import { IconButton } from '#web-shared/ui/icon-button.tsx'
import { providerFor } from '#web-workers/account-model-picker.tsx'
import { LevelEffortPicker } from './effort-picker.tsx'
import { AddModelChip } from './level-row.tsx'
import { shortModel } from './model-chip.tsx'
import { runOrder } from './run-order.ts'

const CHIP = 'inline-flex min-w-0 items-center gap-1 rounded-full border border-line bg-raised py-0.5 pr-0.5 pl-2 text-meta'

type HelperModel = Omit<AgentConfig, 'quota'>

// One agent or a list of models both read as a list; a list keeps its own effort.
const helperModels = ({ helper }: { helper: HelperSetting }): HelperModel[] => {
  if (typeof helper !== 'object') {
    return []
  }

  return 'models' in helper ? helper.models : [helper]
}

const isList = ({ helper }: { helper: HelperSetting }): helper is HelperModels =>
  typeof helper === 'object' && 'models' in helper

function HelperChip({
  model,
  effective,
  remove,
}: {
  model: HelperModel
  effective?: EffectiveDispatch
  remove(): void
}) {
  const provider = providerFor({ harness: model.harness })
  const account = runOrder({
    effective,
    candidate: model,
  })[0]

  return (
    <span className={CHIP}>
      <Icon name={provider.icon} size={ICON_SIZE.badge} />
      <span className="truncate font-mono">{shortModel({ model: model.model })}</span>
      {account && <span className="truncate text-muted">{account}</span>}
      <IconButton
        size="compact"
        icon="close"
        iconSize={ICON_SIZE.badge}
        label={`Remove ${shortModel({ model: model.model })} from the routine helper`}
        onClick={remove}
      />
    </span>
  )
}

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
  const models = helperModels({ helper })
  const effort = isList({ helper }) ? helper.effort : models[0]?.effort
  const automatic = helper === 'auto' ? 'Automatic' : 'Off'

  const keep = ({ list }: { list: HelperModel[] }): HelperSetting => {
    if (!list.length) {
      return 'auto'
    }

    return isList({ helper }) || list.length > 1 ? {
      effort: effort ?? 'medium',
      models: list,
    } : list[0]!
  }

  return (
    <div className="helper-row grid grid-cols-level gap-x-3 gap-y-1.5 max-phone:grid-cols-1" data-level="helper">
      <span className="flex flex-col items-start gap-0.5 max-phone:flex-row max-phone:items-center max-phone:gap-2.5">
        <span className="inline-flex items-center gap-1.75">
          <Icon name="helper" size={ICON_SIZE.inline} />
          <b className="font-mono text-meta tracking-eyebrow uppercase">Routine helper</b>
        </span>
        {effort && (
          <LevelEffortPicker
            command={command}
            connected={connected}
            label="Effort for the routine helper"
            effort={effort}
            models={models}
            change={({ effort: next }) => save({
              helper: isList({ helper }) ? {
                ...helper,
                effort: next,
              } : {
                ...models[0]!,
                effort: next,
              },
            })}
          />
        )}
      </span>
      <span className="text-meta text-muted">Runs Titan’s routine wakes on a cheaper model.</span>
      <span className="col-span-full flex flex-wrap items-center gap-1.5" aria-label="Routine helper model">
        {models.length ? models.map((
          model,
          index,
        ) => (
          <HelperChip
            key={`${model.harness}:${model.model ?? ''}:${model.account ?? ''}`}
            model={model}
            effective={effective}
            remove={() => save({
              helper: keep({
                list: models.filter((
                  _,
                  other,
                ) => other !== index),
              }),
            })}
          />
        )) : <span className={`${CHIP} border-dashed pr-2 text-muted`}>{automatic}</span>}
        <AddModelChip
          effective={effective}
          command={command}
          connected={connected}
          label="Choose the routine helper’s model"
          add={({ candidate }) => save({
            helper: keep({
              list: [
                ...models,
                candidate,
              ],
            }),
          })}
        />
      </span>
    </div>
  )
}
