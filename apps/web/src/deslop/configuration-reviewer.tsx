import { useState } from 'react'
import type { ConfigurationField, DeslopConfiguration } from '#deslop/model.ts'
import type { Command } from '#web-connection/connection.ts'
import { AddMenu } from '#web-poleis/add-menu.tsx'
import { ICON_SIZE } from '#web-shared/icons.tsx'
import { Input } from '#web-shared/ui/controls.tsx'
import { IconButton } from '#web-shared/ui/icon-button.tsx'
import { SettingRow } from '#web-shared/ui/setting-row.tsx'
import { recordOf, type ConfigurationDocument } from './configuration-commands.tsx'

const MODEL_PARTS = [
  'model',
  'effort',
]

type Ready = Extract<DeslopConfiguration, { files: unknown }>

function namesOf({ value }: { value: unknown }): string[] {
  if (Array.isArray(value)) {
    return value.map(String)
  }

  return typeof value === 'string' ? [value] : []
}

const reviewerOf = ({ names }: { names: string[] }) => names.length > 1 ? names : names[0]

const withoutEmpty = ({ document }: { document: ConfigurationDocument }) =>
  Object.fromEntries(Object.entries(document).filter(([
    , value,
  ]) => value !== undefined))

function ModelPart({
  label,
  value,
  disabled,
  save,
}: {
  label: string
  value: string
  disabled: boolean
  save({ value }: { value: string }): void
}) {
  const [
    typed,
    setTyped,
  ] = useState<string>()

  return (
    <Input
      className="w-full"
      aria-label={label}
      placeholder="default"
      value={typed ?? value}
      disabled={disabled}
      onChange={event => setTyped(event.target.value)}
      onBlur={() => {
        const next = typed?.trim()
        setTyped(undefined)

        if (next !== undefined && next !== value) {
          save({ value: next })
        }
      }}
    />
  )
}

export function ReviewerSetting({
  project,
  configuration,
  field,
  command,
  disabled,
  saved,
  notify,
}: {
  project: string
  configuration: Ready
  field: ConfigurationField
  command: Command
  disabled: boolean
  saved({ configuration }: { configuration: Ready }): void
  notify({ text }: { text: string }): void
}) {
  const [
    query,
    setQuery,
  ] = useState('')
  const [
    saving,
    setSaving,
  ] = useState(false)
  const file = configuration.files.find(({ scope }) => scope === 'person')
  const document = recordOf({ value: file?.value })
  const names = namesOf({ value: document.reviewer })
  const models = recordOf({ value: document.reviewerModels })
  const locked = disabled || saving || Boolean(file?.errors.length)

  const save = async ({ change }: { change: ConfigurationDocument }) => {
    setSaving(true)

    try {
      const next = withoutEmpty({
        document: {
          ...document,
          ...change,
        },
      })
      const answer = await command({
        name: 'deslop-configuration',
        args: [
          'write',
          project,
          'person',
          JSON.stringify(next),
          file?.sha256 ?? 'none',
        ],
      })
      saved({ configuration: answer.configuration as Ready })
    } catch (error) {
      notify({ text: (error as Error).message })
    } finally {
      setSaving(false)
    }
  }

  const saveModel = ({
    name,
    part,
    value,
  }: {
    name: string
    part: string
    value: string
  }) => save({
    change: {
      reviewerModels: {
        ...models,
        [name]: withoutEmpty({
          document: {
            ...recordOf({ value: models[name] }),
            [part]: value || undefined,
          },
        }),
      },
    },
  })

  return (
    <SettingRow icon="model" label={field.title ?? 'Reviewer'} description={field.description ?? ''}>
      <ol aria-label="Reviewers" className="m-0 flex list-none flex-col gap-1.5 p-0 max-phone:gap-3.5">
        {names.map(name => (
          <li key={name} className="grid grid-cols-reviewer items-center gap-1.5 max-phone:grid-cols-reviewer-phone">
            <b className="truncate max-phone:col-span-full">{name}</b>
            {MODEL_PARTS.map(part => (
              <ModelPart
                key={part}
                label={`${part === 'model' ? 'Model' : 'Effort'} of ${name}`}
                value={String(recordOf({ value: models[name] })[part] ?? '')}
                disabled={locked}
                save={({ value }) => void saveModel({
                  name,
                  part,
                  value,
                })}
              />
            ))}
            <IconButton
              icon="close"
              iconSize={ICON_SIZE.inline}
              size="small"
              label={`Remove ${name}`}
              disabled={locked}
              onClick={() => void save({
                change: { reviewer: reviewerOf({ names: names.filter(kept => kept !== name) }) },
              })}
            />
          </li>
        ))}
      </ol>
      <div className="mt-2 flex items-center gap-2">
        <AddMenu
          label="Add a reviewer"
          field="Search reviewers"
          items={(field.choices ?? []).filter(choice => !names.includes(choice)).map(choice => ({
            key: choice,
            title: choice,
            detail: '',
          }))}
          query={query}
          filter={query}
          empty="No other reviewer."
          disabled={locked}
          change={({ query: next }) => setQuery(next)}
          add={({ key }) => void save({
            change: {
              reviewer: reviewerOf({
                names: [
                  ...names,
                  key,
                ],
              }),
            },
          })}
        />
        <span className="text-muted">{names.length ? 'The next one takes over when the first cannot run.' : 'The agent that starts deslop reviews.'}</span>
      </div>
    </SettingRow>
  )
}
