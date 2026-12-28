import { useLayoutEffect, useRef, useState } from 'react'
import type { ConfigurationField, ReadConfiguration } from '#deslop/model.ts'
import type { Command } from '#web-connection/connection.ts'
import { AddMenu } from '#web-shared/ui/add-menu.tsx'
import { ICON_SIZE } from '#web-shared/icons.tsx'
import { Input } from '#web-shared/ui/controls.tsx'
import { IconButton } from '#web-shared/ui/icon-button.tsx'
import { SettingRow } from '#web-shared/ui/setting-row.tsx'
import { recordOf, type ConfigurationDocument } from './configuration-commands.tsx'
import { Mistakes } from './configuration-field.tsx'

const MODEL_PARTS = [
  'model',
  'effort',
]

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

const personFile = ({ configuration }: { configuration: ReadConfiguration }) =>
  configuration.files.find(({ scope }) => scope === 'person')

interface ChangeDocument {
  ({ document }: { document: ConfigurationDocument }): ConfigurationDocument
}

function ModelPart({
  label,
  value,
  disabled,
  save,
}: {
  label: string
  value: string
  disabled: boolean
  save({ value }: { value: string }): Promise<boolean>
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

        if (next === undefined || next === value) {
          setTyped(undefined)

          return
        }

        void save({ value: next }).then(done => {
          setTyped(current => done && current?.trim() === next ? undefined : current)
        })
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
  configuration: ReadConfiguration
  field: ConfigurationField
  command: Command
  disabled: boolean
  saved({ configuration }: { configuration: ReadConfiguration }): void
  notify({ text }: { text: string }): void
}) {
  const [
    query,
    setQuery,
  ] = useState('')
  const newest = useRef(configuration)
  useLayoutEffect(
    () => {
      newest.current = configuration
    },
    [configuration],
  )
  const saves = useRef(Promise.resolve(true))
  const file = personFile({ configuration })
  const document = recordOf({ value: file?.value })
  const names = namesOf({ value: document.reviewer })
  const models = recordOf({ value: document.reviewerModels })
  const locked = disabled || Boolean(file?.errors.length)

  const write = async ({ change }: { change: ChangeDocument }) => {
    const current = personFile({ configuration: newest.current })

    try {
      const changed = change({ document: recordOf({ value: current?.value }) })
      const next = withoutEmpty({ document: changed })
      const answer = await command({
        name: 'deslop-configuration',
        args: [
          'write',
          project,
          'person',
          JSON.stringify(next),
          current?.sha256 ?? 'none',
        ],
      })
      newest.current = answer.configuration as ReadConfiguration
      saved({ configuration: newest.current })

      return true
    } catch (error) {
      notify({ text: (error as Error).message })

      return false
    }
  }

  const save = ({ change }: { change: ChangeDocument }) => {
    saves.current = saves.current.then(() => write({ change }))

    return saves.current
  }

  const changeNames = ({ next }: { next({ names }: { names: string[] }): string[] }) => save({
    change: ({ document: current }) => ({
      ...current,
      reviewer: reviewerOf({ names: next({ names: namesOf({ value: current.reviewer }) }) }),
    }),
  })

  const saveModel = ({
    name,
    part,
    value,
  }: {
    name: string
    part: string
    value: string
  }) => save({
    change: ({ document: current }) => {
      const currentModels = recordOf({ value: current.reviewerModels })

      return {
        ...current,
        reviewerModels: {
          ...currentModels,
          [name]: withoutEmpty({
            document: {
              ...recordOf({ value: currentModels[name] }),
              [part]: value || undefined,
            },
          }),
        },
      }
    },
  })

  return (
    <SettingRow icon="model" label={field.title ?? 'Reviewer'} description={field.description ?? ''}>
      {file?.exists && (
        <p className="mx-0 mt-0 mb-2 text-meta text-muted">
          {'from '}
          <code className="font-mono text-code">~/.deslop/settings.json</code>
        </p>
      )}
      <Mistakes errors={file?.errors ?? []} />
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
                save={({ value }) => saveModel({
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
              onClick={() => void changeNames({
                next: ({ names: current }) => current.filter(kept => kept !== name),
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
          add={({ key }) => void changeNames({
            next: ({ names: current }) => [
              ...current,
              key,
            ],
          })}
        />
        <span className="text-muted">{names.length ? 'The next one takes over when the first cannot run.' : 'The agent that starts deslop reviews.'}</span>
      </div>
    </SettingRow>
  )
}
