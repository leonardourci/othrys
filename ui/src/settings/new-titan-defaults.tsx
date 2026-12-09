import type { AgentDefaults, NewTitanDefaults } from '#settings/model.ts'
import { harnessAccount } from '#workers/account-choice.ts'
import { harnessControls } from '#workers/controls.ts'
import type { EffectiveDispatch, Harness } from '#workers/dispatch-config.ts'
import { HARNESSES, providerIdOf } from '#workers/providers.ts'
import type { Command } from '#web-app/connection.ts'
import { SettingStack } from '#web-shared/ui/setting-row.tsx'
import { PickerField, useModels } from '#web-workers/agent-picker.tsx'
import { accountName, providerFor } from '#web-workers/account-model-picker.tsx'
import { modelOptions } from '#web-workers/model-options.ts'
import type { Save } from './titan-settings.tsx'

const FIELDS = [
  {
    field: 'model',
    label: 'Model',
  },
  {
    field: 'effort',
    label: 'Effort',
  },
  {
    field: 'mode',
    label: 'Mode',
  },
] as const

function DefaultsRow({
  title,
  harness,
  account,
  folder,
  value,
  inheritedLabels,
  command,
  connected,
  change,
}: {
  title: string
  harness: Harness
  account?: string
  folder?: string
  value: AgentDefaults
  inheritedLabels: Required<AgentDefaults>
  command: Command
  connected: boolean
  change({ next }: { next: AgentDefaults }): void
}) {
  const catalog = useModels({
    harness,
    account,
    folder,
    command,
    connected: connected && !!account,
  })
  const controls = harnessControls({
    provider: providerIdOf({ harness }),
    hosted: true,
  })?.controls ?? []

  return (
    <div className="flex flex-wrap items-center gap-2" role="group" aria-label={title}>
      <strong className="w-full text-ui">{title}</strong>
      {FIELDS.map(({
        field,
        label,
      }) => {
        const chosen = value[field]
        const listed = field === 'model'
          ? modelOptions({
            models: catalog.models ?? [],
            selected: chosen,
          }).options
          : controls.find(control => control.setting === field)?.options ?? []
        const options = [
          {
            value: '',
            label: inheritedLabels[field],
          },
          ...listed.map(option => ({
            value: option.value,
            label: option.label,
          })),
        ]

        if (chosen && !options.some(option => option.value === chosen)) {
          options.push({
            value: chosen,
            label: chosen,
          })
        }

        return (
          <PickerField
            key={field}
            label={label}
            value={chosen ?? ''}
            options={options}
            disabled={!connected}
            onChange={({ value: picked }) => change({
              next: {
                ...value,
                [field]: picked || undefined,
              },
            })}
          />
        )
      })}
    </div>
  )
}

const PROVIDER_UNSET = {
  model: 'Login’s model',
  effort: 'Model’s effort',
  mode: 'Bypass permissions (built in)',
}
const ACCOUNT_UNSET = {
  model: 'Provider’s model',
  effort: 'Provider’s effort',
  mode: 'Provider’s mode',
}

function replaceOrRemoveEmptyEntry({
  record,
  key,
  entry,
}: {
  record: object
  key: string
  entry: object
}) {
  const others = Object.entries(record).filter(([name]) => name !== key)
  const hasOverrides = Object.values(entry).some(Boolean)

  return Object.fromEntries(hasOverrides ? [
    ...others,
    [
      key,
      entry,
    ],
  ] : others)
}

export function NewTitanDefaultsFields({
  defaults,
  effective,
  command,
  connected,
  save,
}: {
  defaults: NewTitanDefaults
  effective: EffectiveDispatch
  command: Command
  connected: boolean
  save: Save
}) {
  const store = ({ next }: { next: NewTitanDefaults }) =>
    save({ patch: { newTitanDefaults: next } })

  return (
    <SettingStack >
      {HARNESSES.map(harness => {
        const account = harnessAccount({
          effective,
          harness,
        })

        return (
          <DefaultsRow
            key={`provider:${harness}`}
            title={providerFor({ harness }).label}
            harness={harness}
            account={account}
            folder={account ? effective.accounts[account]?.folder : undefined}
            value={defaults[harness] ?? {}}
            inheritedLabels={PROVIDER_UNSET}
            command={command}
            connected={connected}
            change={({ next }) => store({
              next: replaceOrRemoveEmptyEntry({
                record: defaults,
                key: harness,
                entry: next,
              }),
            })}
          />
        )
      })}
      {Object.entries(effective.accounts).map(([
        name,
        login,
      ]) => (
        <DefaultsRow
          key={`account:${name}`}
          title={accountName({
            account: name,
            effective,
          })}
          harness={login.provider}
          account={name}
          folder={login.folder}
          value={defaults.accounts?.[name] ?? {}}
          inheritedLabels={ACCOUNT_UNSET}
          command={command}
          connected={connected}
          change={({ next }) => store({
            next: replaceOrRemoveEmptyEntry({
              record: defaults,
              key: 'accounts',
              entry: replaceOrRemoveEmptyEntry({
                record: defaults.accounts ?? {},
                key: name,
                entry: next,
              }),
            }),
          })}
        />
      ))}
    </SettingStack>
  )
}
