import { useRef, useState } from 'react'
import { providerIdOf } from '#agents/providers.ts'
import type { AgentConfig } from '#workers/model.ts'
import { harnessControls } from '#agents/controls.ts'
import type { Command } from '#web-connection/connection.ts'
import { Button, type Option } from '#web-shared/ui/controls.tsx'
import { ICON_SIZE, hasIcon, Icon } from '#web-shared/icons.tsx'
import { Tooltip } from '#web-shared/ui/tooltip.tsx'
import { PickerField, PickerShell, useModels, type CellMark } from './agent-picker.tsx'
import { useModelName } from '#web-accounts/model-names.ts'
import { modelOptions } from '#web-accounts/model-options.ts'
import { AccountModelPicker, accountName, type Selection } from '#web-accounts/account-model-picker.tsx'
import { AgentSettingsMenu, choiceIcon, usePickerPlace, type FastSetting, type SettingChoice } from './agent-settings-menu.tsx'
import { resolvedAccount, useTitanDispatch } from '#web-accounts/heads-dispatch.ts'
import { runOrder } from '#web-accounts/run-order.ts'
import { saveSharedSettings, useSharedSettings } from '#web-settings/shared-settings.ts'

const PICKERS_CLASS = 'titan-agent-pickers flex min-w-0 flex-1 flex-wrap items-center gap-0.5 in-[.settings-page]:gap-(--settings-column-gap) data-folded:relative in-[.settings-page]:[&_.fast-toggle]:w-(--agent-control-h) [&_.picker-field]:block [&_.picker-field]:min-w-0 [&_.picker-field]:text-meta [&_.picker-field>span]:hidden [&_.select]:min-w-0 [&_.select-menu]:absolute [&_.select-menu]:top-auto [&_.select-menu]:bottom-control-menu [&_.select>.button]:min-h-6.5 [&_.select>.button]:gap-0.75 [&_.select>.button]:border-0 [&_.select>.button]:bg-transparent [&_.select>.button]:px-1.25 [&_.select>.button]:py-0.5 [&_.select>.button]:text-meta [&_.select>.button]:text-muted [&_.select>.button>svg:not(:last-child)]:text-ink in-[.settings-page]:[&_:is(.select>.button,.account-model-picker>.button,.fast-toggle)]:min-h-(--agent-control-h) in-[.settings-page]:[&_:is(.select>.button,.account-model-picker>.button,.fast-toggle)]:text-ui [&_:is(.select>.button,.account-model-picker>.button,.fast-toggle):is(:hover,:focus-visible):not(:disabled)]:bg-hover [&[data-folded]>.agent-pickers-row]:pointer-events-none [&[data-folded]>.agent-pickers-row]:invisible [&[data-folded]>.agent-pickers-row]:absolute'

const ALL_FIELDS = [
  'effort',
  'fast',
] as const

export function AgentPickers({
  agent,
  command,
  connected,
  disabled = false,
  label,
  onChange,
  defaultAction = 'save',
  fields = ALL_FIELDS,
  marks,
  describedBy,
  selectionLabel = 'Model',
  fastNote,
  lastUsed,
  foldable = false,
  notStarted = false,
}: {
  agent: AgentConfig
  lastUsed?: AgentConfig
  command: Command
  connected: boolean
  // Locks the pickers while still reading the catalogs, so the model keeps its display name.
  disabled?: boolean
  label: string
  onChange({ next }: { next: AgentConfig }): void | Promise<unknown>
  defaultAction?: 'save' | 'none'
  fields?: readonly (typeof ALL_FIELDS)[number][]
  // Set when each picker is a cell of a table, such as Settings' heads dispatch rules.
  marks?: Partial<Record<'model' | 'effort' | 'fast', CellMark>>
  describedBy?: string
  selectionLabel?: string
  // What Fast reaches beyond this agent, added to its tooltip.
  fastNote?: string
  // Folds into one settings button when the row is too narrow for every picker, as in the composer.
  foldable?: boolean
  notStarted?: boolean
}) {
  const controls = harnessControls({
    provider: providerIdOf({ harness: agent.harness }),
    hosted: true,
  })
  const {
    effective,
    error: dispatchError,
  } = useTitanDispatch({ command })
  const [
    saveError,
    setSaveError,
  ] = useState('')
  const account = resolvedAccount({
    effective,
    agent: {
      harness: agent.harness,
      account: agent.account,
    },
  })
  const catalog = useModels({
    harness: agent.harness,
    account,
    folder: account ? effective?.accounts[account]?.folder : undefined,
    command,
    connected: connected && !!account,
  })
  const nameModel = useModelName()
  const picker = modelOptions({
    models: catalog.models ?? [],
    selected: agent.model,
  })
  // A model the catalog does not list still runs with the harness's defaults.
  const offered = catalog.models?.find(option => option.value === picker.value)
    ?? catalog.models?.find(option => option.isDefault || option.value === 'default') ?? catalog.models?.[0]
  const named = {
    model: agent.model && agent.model !== 'default' ? agent.model : picker.value,
    effort: agent.effort ?? offered?.defaultEffort,
  }
  const resolved: AgentConfig = {
    ...agent,
    account,
    // Fast mode starts off; only the toggle turns it on.
    fast: agent.fast ?? false,
  }

  for (const field of [
    'model',
    'effort',
  ] as const) {
    if (named[field]) {
      resolved[field] = named[field]
    }
  }

  const ready = !!catalog.models
  // Fast shows for a model with a Fast tier, and while it is on so it can be turned off.
  const fastShown = fields.includes('fast') && (!ready || offered?.fast || agent.fast)
  // A table cell keeps its place with a dash instead.
  const fastDash = fields.includes('fast') && !fastShown && marks !== undefined
  const defaults = useSharedSettings()?.titanDefaults

  const defaultModel = ({
    harness,
    account,
  }: Pick<AgentConfig, 'harness' | 'account'>) => account
    ? defaults?.accounts?.[account]?.model
    : defaults?.[harness]?.model

  const change = async ({ next }: { next: AgentConfig }) => {
    setSaveError('')

    try {
      await onChange({ next })
    } catch (error) {
      setSaveError((error as Error).message)
    }
  }

  const saveDefault = async ({ next }: { next: AgentConfig }) => {
    if (!defaults) {
      return
    }

    setSaveError('')

    try {
      const account = next.account
      const titanDefaults = account ? {
        ...defaults,
        accounts: {
          ...defaults.accounts,
          [account]: {
            ...defaults.accounts?.[account],
            model: next.model,
          },
        },
      } : {
        ...defaults,
        [next.harness]: {
          ...defaults[next.harness],
          model: next.model,
        },
      }

      await saveSharedSettings({
        command,
        patch: { titanDefaults },
      })
    } catch (error) {
      setSaveError((error as Error).message)
    }
  }

  const modelLabel = picker.value ? nameModel({ model: picker.value }) : 'Model'
  const locked = !connected || disabled
  const startChoosesAccount = notStarted && runOrder({
    effective,
    candidate: agent,
  }).length > 1
  const accountText = startChoosesAccount ? 'Chosen at start' : accountName({
    account,
    effective,
  })
  const selection: Selection | undefined = effective && {
    lastUsed,
    agent: {
      ...agent,
      model: picker.value,
    },
    account: startChoosesAccount ? undefined : account,
    effective,
    command,
    connected,
    change,
    defaultModel,
    saveDefault: defaults && defaultAction !== 'none' ? saveDefault : undefined,
  }
  const choices: SettingChoice[] = (['effort'] as const).filter(field => fields.includes(field)).map(field => {
    const value = named[field]
    const supplied = controls?.controls.find(c => c.setting === field)?.options ?? []
    const listed = offered?.efforts?.map(value => {
      const known = supplied.find(option => option.value === value)

      return known ?? {
        value,
        label: value,
      }
    }) ?? supplied
    const options = listed.map(o => {
      const option: Option = {
        value: o.value,
        label: o.label,
      }
      const icon = `${field}-${o.value}`

      if (hasIcon({ name: icon })) {
        option.icon = icon
      }

      return option
    })

    if (value && !offered?.efforts && !options.some(o => o.value === value)) {
      options.push({
        value,
        label: value,
      })
    }

    return {
      field,
      title: 'Effort',
      value: value ?? '',
      options,
      // The picker keeps its place, disabled, until the catalog names the harness default.
      disabled: locked || !catalog.models,
      choose: ({ value }: { value: string }) => change({
        next: {
          ...agent,
          [field]: value,
        },
      }),
    }
  })
  const toggleFast = () => change({
    next: {
      ...agent,
      fast: !agent.fast,
    },
  })
  const fast: FastSetting | undefined = fastShown ? {
    on: agent.fast === true,
    disabled: locked,
    note: fastNote,
    toggle: toggleFast,
  } : undefined
  const room = useRef<HTMLDivElement>(null)
  const row = useRef<HTMLDivElement>(null)
  const place = usePickerPlace({
    room,
    row,
  })
  const folded = place.folded && foldable && !!selection
  const alert = saveError && <small role="alert">{saveError}</small>

  const pickers = (
    <>
      {selection ? (
        <PickerShell
          data-changed={marks?.model?.changed || undefined}
          data-invalid={marks?.model?.invalid || undefined}
        >
          <AccountModelPicker
            {...selection}
            label={selectionLabel}
            modelLabel={modelLabel}
            accountText={accountText}
            disabled={locked}
            invalid={marks?.model?.invalid}
            describedBy={describedBy}
          />
        </PickerShell>
      ) : <small role="status">{dispatchError ?? 'Loading accounts…'}</small>}
      {!foldable && alert}
      {choices.map(choice => (
        <PickerField
          key={choice.field}
          fallbackIcon={choiceIcon({ choice })}
          iconSize={ICON_SIZE.toolbar}
          label={'Effort'}
          value={choice.value}
          options={choice.options}
          disabled={choice.disabled}
          mark={marks?.[choice.field]}
          onChange={choice.choose}
        />
      ))}
      {fastDash && (
        <Tooltip content="Fast isn't available for this model">
          <span className="fast-unavailable inline-flex min-h-(--agent-control-h) w-(--agent-control-h) cursor-default items-center justify-center text-muted opacity-60" tabIndex={0} aria-label="Fast isn't available for this model">–</span>
        </Tooltip>
      )}
      {fastShown && (
        <Tooltip
          content={[
            agent.fast ? 'Fast mode on.' : 'Fast mode off.',
            fastNote,
          ].filter(Boolean).join(' ')}
        >
          <Button
            className="fast-toggle min-h-6.5 px-1.5 py-0.5 text-meta text-muted aria-pressed:text-gold"
            data-changed={marks?.fast?.changed || undefined}
            aria-label="Fast mode"
            aria-pressed={agent.fast === true}
            disabled={locked}
            onClick={toggleFast}
          >
            <Icon name={agent.fast ? 'fast-on' : 'fast'} size={ICON_SIZE.toolbar} />
          </Button>
        </Tooltip>
      )}
    </>
  )

  if (!foldable) {
    return <div className={PICKERS_CLASS} aria-label={label}>{pickers}</div>
  }

  // The full row stays laid out but hidden while folded, so its width says when it fits again.
  return (
    <div
      className={PICKERS_CLASS}
      aria-label={label}
      ref={room}
      data-compact={(folded && place.compact) || undefined}
      data-folded={folded || undefined}
      data-own-line={place.ownLine || undefined}
    >
      <div className="agent-pickers-row flex w-max flex-none items-center gap-inherit" ref={row} inert={folded}>{pickers}</div>
      {folded && selection && (
        <AgentSettingsMenu
          label={label}
          selection={selection}
          modelLabel={modelLabel}
          accountText={accountText}
          choices={choices}
          fast={fast}
          disabled={locked}
          iconSize={ICON_SIZE.toolbar}
          compact={place.compact}
        />
      )}
      {alert}
    </div>
  )
}
