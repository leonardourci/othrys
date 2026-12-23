import type { ComponentProps } from 'react'
import type { Candidate, EffectiveDispatch, Harness } from '#workers/dispatch-config.ts'
import { LEVELS, type LevelName } from '#workers/levels.ts'
import { accountLabel } from '#workers/account-choice.ts'
import { ICON_SIZE, Icon } from '#web-shared/icons.tsx'
import { Button } from '#web-shared/ui/controls.tsx'
import { IconButton } from '#web-shared/ui/icon-button.tsx'
import { Popover } from '#web-shared/ui/popover.tsx'
import { Tooltip } from '#web-shared/ui/tooltip.tsx'
import { providerFor } from '#web-workers/account-model-picker.tsx'
import { LevelBars } from './level-bars.tsx'

const PROVIDER_SHORT: Record<Harness, string> = {
  agent: 'command',
  claude: 'Claude',
  codex: 'Codex',
  pi: 'Pi',
}

const CHIP = 'model-chip inline-flex max-w-full min-w-0 items-center gap-1 rounded-full border border-line bg-raised py-0.5 pr-0.5 pl-2 text-meta data-now:border-green'

// Model ids lose the provider name the icon already shows: claude-opus-5-5 reads opus-5-5.
export const shortModel = ({ model }: { model?: string }) => model?.replace(
  /^claude-/,
  '',
) ?? 'default model'

// The accounts a chip can run on, in the order dispatch tries them: its fixed account, or the provider's
// accounts in dispatch.workers. An account missing from that order is never picked on its own.
export const chipAccounts = ({
  candidate,
  effective,
}: {
  candidate: Pick<Candidate, 'harness' | 'account'>
  effective?: EffectiveDispatch
}) => {
  const order = effective?.dispatch.workers[candidate.harness] ?? []
  const names = candidate.account ? [candidate.account] : order

  return names.map(name => accountLabel({
    name,
    account: effective?.accounts[name],
  }))
}

// The account a chip runs on first: its fixed account, or the first in the worker order.
export const chipAccount = ({
  candidate,
  effective,
}: {
  candidate: Pick<Candidate, 'harness' | 'account'>
  effective?: EffectiveDispatch
}) => chipAccounts({
  candidate,
  effective,
})[0] ?? `no ${PROVIDER_SHORT[candidate.harness]} account`

export interface ChipActions {
  setAccount({ account }: { account?: string }): void
  move({ by }: { by: -1 | 1 }): void
  toggleLevel({ level }: { level: LevelName }): void
  remove(): void
}

function ChipMenu({
  candidate,
  effective,
  inLevels,
  first,
  last,
  actions,
  close,
}: {
  candidate: Candidate
  effective?: EffectiveDispatch
  inLevels: LevelName[]
  first: boolean
  last: boolean
  actions: ChipActions
  close(): void
}) {
  const accounts = Object.entries(effective?.accounts ?? {}).filter(([
    , account,
  ]) => account.provider === candidate.harness)

  const choose = ({ act }: { act(): void }) => () => {
    act(); close()
  }

  const tick = ({ on }: { on: boolean }) => <span className="inline-flex w-3.5 text-green">{on && <Icon name="check" size={ICON_SIZE.badge} />}</span>

  return (
    <div className="model-chip-menu flex flex-col gap-0.5 [&>.eyebrow]:px-1.75 [&>.eyebrow]:pt-1.5">
      <span className="eyebrow">Account</span>
      <Button variant="menu-choice" aria-pressed={!candidate.account} onClick={choose({ act: () => actions.setAccount({}) })}>
        {tick({ on: !candidate.account })}<span>First free in the worker order</span>
      </Button>
      {accounts.map(([
        name,
        account,
      ]) => (
        <Button
          key={name}
          variant="menu-choice"
          aria-pressed={candidate.account === name}
          onClick={choose({ act: () => actions.setAccount({ account: name }) })}
        >
          {tick({ on: candidate.account === name })}
          <span className="font-mono">{accountLabel({
            name,
            account,
          })}
          </span>
        </Button>
      ))}
      <span className="eyebrow">Levels</span>
      {[...LEVELS].reverse().map(level => (
        <Button
          key={level}
          variant="menu-choice"
          aria-pressed={inLevels.includes(level)}
          onClick={choose({ act: () => actions.toggleLevel({ level }) })}
        >
          {tick({ on: inLevels.includes(level) })}<LevelBars level={level} /><span>{level}</span>
        </Button>
      ))}
      <span className="eyebrow">Order</span>
      <Button variant="menu-choice" disabled={first} onClick={choose({ act: () => actions.move({ by: -1 }) })}>
        <Icon name="chevron_up" size={ICON_SIZE.inline} /><span>Try earlier</span>
      </Button>
      <Button variant="menu-choice" disabled={last} onClick={choose({ act: () => actions.move({ by: 1 }) })}>
        <Icon name="chevron_down" size={ICON_SIZE.inline} /><span>Try later</span>
      </Button>
      <Button variant="menu-choice" className="text-red" onClick={choose({ act: actions.remove })}>
        <Icon name="close" size={ICON_SIZE.inline} /><span>Remove</span>
      </Button>
    </div>
  )
}

export function ModelChip({
  candidate,
  effective,
  startsNow,
  effort,
  inLevels,
  first,
  last,
  actions,
  ...drag
}: {
  candidate: Candidate
  effective?: EffectiveDispatch
  startsNow: boolean
  // The effort this model really runs with, shown only when it differs from its level's.
  effort?: {
    runs: string
    note: string
  }
  inLevels: LevelName[]
  first: boolean
  last: boolean
  actions: ChipActions
} & Pick<ComponentProps<'span'>, 'draggable' | 'onDragStart' | 'onDragEnd'>) {
  const provider = providerFor({ harness: candidate.harness })
  const model = shortModel({ model: candidate.model })
  const account = chipAccount({
    candidate,
    effective,
  })
  const usable = chipAccounts({
    candidate,
    effective,
  })
  const uses = usable.length ? `Runs on ${usable.join(', then ')}` : `No ${PROVIDER_SHORT[candidate.harness]} account in the worker order`

  return (
    <span
      className={CHIP}
      data-now={startsNow || undefined}
      data-model={candidate.model}
      {...drag}
    >
      {startsNow && <span className="inline-flex text-green" aria-label="Starts now"><Icon name="check" size={ICON_SIZE.badge} /></span>}
      <Icon name={provider.icon} size={ICON_SIZE.badge} />
      <Popover
        label={`${model} on ${account}: account, levels and order. ${uses}`}
        className="[&>.button]:min-h-0 [&>.button]:gap-1 [&>.button]:p-0 [&>.button]:text-meta"
        trigger={(
          <>
            <span className="truncate font-mono">{model}</span>
            <span className="truncate text-muted">{account}</span>
          </>
        )}
      >
        {({ close }) => (
          <ChipMenu
            candidate={candidate}
            effective={effective}
            inLevels={inLevels}
            first={first}
            last={last}
            actions={actions}
            close={close}
          />
        )}
      </Popover>
      {effort && (
        <Tooltip content={effort.note}>
          <span className="model-chip-effort text-muted" tabIndex={0}>{effort.runs}</span>
        </Tooltip>
      )}
      <IconButton
        size="compact"
        icon="close"
        iconSize={ICON_SIZE.badge}
        label={`Remove ${model} on ${account}`}
        onClick={actions.remove}
      />
    </span>
  )
}
