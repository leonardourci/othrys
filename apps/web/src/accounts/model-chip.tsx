import type { Command } from '#web-connection/connection.ts'
import type { Candidate, EffectiveDispatch, Harness } from '#accounts/dispatch-config.ts'
import { accountLabel } from '#accounts/account-choice.ts'
import { ICON_SIZE, Icon } from '#web-shared/icons.tsx'
import { AddChip, Chip, ChipTrigger } from '#web-shared/ui/chip.tsx'
import { Tooltip } from '#web-shared/ui/tooltip.tsx'
import { providerFor, SelectionMenu } from './account-model-picker.tsx'
import { ModelPicker } from './model-menu.tsx'
import { runOrder } from './run-order.ts'

const PROVIDER_SHORT: Record<Harness, string> = {
  agent: 'command',
  claude: 'Claude',
  codex: 'Codex',
  pi: 'Pi',
}

export const modelLine = ({ candidate }: { candidate: Candidate }): Candidate => ({
  harness: candidate.harness,
  ...candidate.model ? { model: candidate.model } : {},
  ...candidate.account ? { account: candidate.account } : {},
})

export const shortModel = ({ model }: { model?: string }) => model?.replace(
  /^claude-/,
  '',
) ?? 'default model'

export function ModelChip({
  candidate,
  effective,
  command,
  connected,
  startsOn,
  effort,
  change,
  remove,
}: {
  candidate: Candidate
  effective?: EffectiveDispatch
  command: Command
  connected: boolean
  // The account it starts on now, for the one model of its list that quota picks.
  startsOn?: string
  effort?: {
    runs: string
    note: string
  }
  change({ next }: { next: Candidate }): void
  remove: {
    label: string
    run(): void
  }
}) {
  const provider = providerFor({ harness: candidate.harness })
  const model = shortModel({ model: candidate.model })
  const accounts = effective && runOrder({
    effective,
    candidate,
  })
  const shownAccount = startsOn ?? candidate.account
  const account = shownAccount && accountLabel({
    name: shownAccount,
    account: effective?.accounts[shownAccount],
  })
  const missing = accounts?.length === 0 ? `no ${PROVIDER_SHORT[candidate.harness]} account` : undefined
  const detail = account ?? missing

  return (
    <Chip
      className="model-chip"
      look={startsOn ? 'selected' : 'plain'}
      data-now={startsOn ? true : undefined}
      data-model={candidate.model}
      remove={remove}
    >
      {startsOn && <span className="inline-flex text-gold" aria-label="Starts now"><Icon name="check" size={ICON_SIZE.badge} /></span>}
      <Icon name={provider.icon} size={ICON_SIZE.badge} />
      <ModelPicker
        label={`Change ${model}`}
        as={ChipTrigger}
        className="flex self-stretch"
        disabled={!effective}
        trigger={(
          <>
            <span className="truncate">{model}</span>
            {detail && <span className="truncate text-muted">{detail}</span>}
          </>
        )}
      >
        {({ close }) => effective && (
          <SelectionMenu
            agent={candidate}
            account={candidate.account}
            effective={effective}
            command={command}
            connected={connected}
            quotaPicksAccount
            firstStep="model"
            change={change}
            close={close}
          />
        )}
      </ModelPicker>
      {effort && (
        <Tooltip content={effort.note}>
          <span className="model-chip-effort text-muted" tabIndex={0}>{effort.runs}</span>
        </Tooltip>
      )}
    </Chip>
  )
}

export function AddModelChip({
  effective,
  command,
  connected,
  label,
  add,
}: {
  effective?: EffectiveDispatch
  command: Command
  connected: boolean
  label: string
  add({ candidate }: { candidate: Candidate }): void
}) {
  if (!effective) {
    return null
  }

  return (
    <ModelPicker as={AddChip} label={label} className="add-model-chip flex">
      {({ close }) => (
        <SelectionMenu
          agent={{ harness: 'claude' }}
          effective={effective}
          command={command}
          connected={connected}
          quotaPicksAccount
          change={({ next }) => add({ candidate: modelLine({ candidate: next }) })}
          close={close}
        />
      )}
    </ModelPicker>
  )
}
