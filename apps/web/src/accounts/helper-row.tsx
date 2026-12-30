import type { Command } from '#web-connection/connection.ts'
import type { Candidate, EffectiveDispatch } from '#accounts/dispatch-config.ts'
import { listedModels } from '#accounts/levels.ts'
import type { HelperSetting } from '#settings/model.ts'
import { ICON_SIZE, Icon } from '#web-shared/icons.tsx'
import { Chip, ChipList } from '#web-shared/ui/chip.tsx'
import { HelperEffortPicker } from './effort-picker.tsx'
import { AddModelChip, ModelChip, modelLine } from './model-chip.tsx'
import { useModelName } from './model-names.ts'

const DEFAULT_EFFORT = 'medium'

const helperModels = ({ helper }: { helper: HelperSetting }): Candidate[] => {
  if (typeof helper !== 'object') {
    return []
  }

  return 'models' in helper ? helper.models : [helper]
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
  const nameModel = useModelName()
  const models = helperModels({ helper })
  const effort = typeof helper === 'object' ? helper.effort : undefined
  const automatic = helper === 'auto' ? 'Automatic' : 'Off'

  const saveModels = ({ kept }: { kept: Candidate[] }) => save({
    helper: kept.length ? {
      effort: effort ?? DEFAULT_EFFORT,
      models: listedModels({ models: kept.map(candidate => modelLine({ candidate })) }),
    } : 'auto',
  })

  return (
    <div className="helper-row flex flex-col gap-1.5" data-level="helper">
      <span className="inline-flex items-center gap-1.75">
        <Icon name="helper" size={ICON_SIZE.inline} />
        <b className="font-mono text-meta tracking-eyebrow uppercase">Routine helper</b>
        {effort && (
          <HelperEffortPicker
            command={command}
            connected={connected}
            label="Effort for the routine helper"
            effort={effort}
            models={models}
            change={({ effort: next }) => save({
              helper: {
                ...helper as Exclude<HelperSetting, string>,
                effort: next,
              },
            })}
          />
        )}
      </span>
      <span className="text-meta text-muted">Runs Titan’s routine wakes on a cheaper model, the one here with the most quota left.</span>
      <ChipList aria-label="Routine helper model">
        {models.length ? models.map((
          model,
          index,
        ) => (
          <ModelChip
            key={`${model.harness}:${model.model ?? ''}:${model.account ?? ''}`}
            candidate={model}
            effective={effective}
            command={command}
            connected={connected}
            change={({ next }) => saveModels({
              kept: models.with(
                index,
                next,
              ),
            })}
            remove={{
              label: `Remove ${nameModel({ model: model.model })} from the routine helper`,
              run: () => saveModels({
                kept: models.toSpliced(
                  index,
                  1,
                ),
              }),
            }}
          />
        )) : <Chip look="empty">{automatic}</Chip>}
        <AddModelChip
          effective={effective}
          command={command}
          connected={connected}
          label="Add a model to the routine helper"
          add={({ candidate }) => saveModels({
            kept: [
              ...models,
              candidate,
            ],
          })}
        />
      </ChipList>
    </div>
  )
}
