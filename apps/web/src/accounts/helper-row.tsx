import type { Command } from '#web-connection/connection.ts'
import type { Candidate, EffectiveDispatch } from '#accounts/dispatch-config.ts'
import type { HelperModels, HelperSetting } from '#settings/model.ts'
import { accountLabel } from '#accounts/account-choice.ts'
import { ICON_SIZE, Icon } from '#web-shared/icons.tsx'
import { Chip, ChipList } from '#web-shared/ui/chip.tsx'
import { providerFor } from './account-model-picker.tsx'
import { HelperEffortPicker } from './effort-picker.tsx'
import { AddModelChip } from './level-row.tsx'
import { shortModel } from './model-chip.tsx'
import { runOrder } from './run-order.ts'

const helperModels = ({ helper }: { helper: HelperSetting }): Candidate[] => {
  if (typeof helper !== 'object') {
    return []
  }

  return 'models' in helper ? helper.models : [helper]
}

function HelperChip({
  model,
  effective,
  remove,
}: {
  model: Candidate
  effective?: EffectiveDispatch
  remove(): void
}) {
  const provider = providerFor({ harness: model.harness })
  const account = runOrder({
    effective,
    candidate: model,
  })[0]

  const name = shortModel({ model: model.model })

  return (
    <Chip
      icon={provider.icon}
      remove={{
        label: `Remove ${name} from the routine helper`,
        run: remove,
      }}
    >
      <span className="truncate">{name}</span>
      {account && (
        <span className="truncate text-muted">{accountLabel({
          name: account,
          account: effective?.accounts[account],
        })}
        </span>
      )}
    </Chip>
  )
}

export function HelperRow({
  helper,
  onlyList,
  effective,
  command,
  connected,
  save,
}: {
  helper: HelperSetting
  onlyList: boolean
  effective?: EffectiveDispatch
  command: Command
  connected: boolean
  save({ helper }: { helper: HelperSetting }): void
}) {
  const models = helperModels({ helper })
  const list: HelperModels | undefined = typeof helper === 'object' && 'models' in helper
    ? helper
    : undefined
  const effort = list ? list.effort : models[0]?.effort
  const automatic = helper === 'auto' ? 'Automatic' : 'Off'

  const keep = ({ kept }: { kept: Candidate[] }): HelperSetting => {
    if (!kept.length) {
      return 'auto'
    }

    return onlyList || list || kept.length > 1 ? {
      effort: effort ?? 'medium',
      models: kept,
    } : kept[0]!
  }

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
              helper: list ? {
                ...list,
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
      <ChipList aria-label="Routine helper model">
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
                kept: models.filter((
                  _,
                  other,
                ) => other !== index),
              }),
            })}
          />
        )) : <Chip look="empty">{automatic}</Chip>}
        <AddModelChip
          effective={effective}
          command={command}
          connected={connected}
          label="Choose the routine helper’s model"
          add={({ candidate }) => save({
            helper: keep({
              kept: [
                ...(list ? models : []),
                candidate,
              ],
            }),
          })}
        />
      </ChipList>
    </div>
  )
}
