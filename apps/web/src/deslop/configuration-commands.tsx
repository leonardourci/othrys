import { useState } from 'react'
import type { ConfigurationError } from '#deslop/model.ts'
import { ICON_SIZE, Icon } from '#web-shared/icons.tsx'
import { Button, Input } from '#web-shared/ui/controls.tsx'
import { IconButton } from '#web-shared/ui/icon-button.tsx'
import { errorsAt, Mistakes } from './configuration-field.tsx'

export type ConfigurationDocument = Record<string, unknown>

export const recordOf = ({ value }: { value: unknown }) =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}

export const kindsOf = ({ document }: { document: ConfigurationDocument }) =>
  Array.isArray(document.kinds) ? document.kinds.map(value => recordOf({ value })) : []

export const pointerPart = ({ name }: { name: string }) => name.replaceAll(
  '~',
  '~0',
).replaceAll(
  '/',
  '~1',
)

function withCommandNames({
  document,
  rename,
}: {
  document: ConfigurationDocument
  rename({ name }: { name: string }): string | undefined
}): ConfigurationDocument {
  const renamed = ({ value }: { value: unknown }) => {
    const entries = Object.entries(recordOf({ value })).flatMap(([
      name,
      kept,
    ]) => {
      const next = rename({ name })

      return next === undefined ? [] : [
        [
          next,
          kept,
        ],
      ]
    })

    return Object.fromEntries(entries)
  }

  return {
    ...document,
    commands: renamed({ value: document.commands }),
    ...document.commandTimeoutMinutes === undefined ? {} : {
      commandTimeoutMinutes: renamed({ value: document.commandTimeoutMinutes }),
    },
    kinds: kindsOf({ document }).map(kind => ({
      ...kind,
      commands: Array.isArray(kind.commands)
        ? kind.commands.flatMap(name => rename({ name: String(name) }) ?? [])
        : kind.commands,
    })),
  }
}

function CommandRow({
  name,
  line,
  disabled,
  rename,
  change,
  remove,
}: {
  name: string
  line: string
  disabled: boolean
  rename({ to }: { to: string }): void
  change({ line }: { line: string }): void
  remove(): void
}) {
  const [
    typed,
    setTyped,
  ] = useState<string>()

  return (
    <li className="grid grid-cols-command items-center gap-1.5 max-phone:grid-cols-command-phone">
      <Input
        className="w-full max-phone:col-span-full"
        aria-label={`Name of ${name}`}
        value={typed ?? name}
        disabled={disabled}
        onChange={event => setTyped(event.target.value)}
        onBlur={() => {
          const to = typed?.trim()
          setTyped(undefined)

          if (to && to !== name) {
            rename({ to })
          }
        }}
      />
      <Input
        className="w-full font-mono text-code"
        aria-label={`What ${name} runs`}
        value={line}
        disabled={disabled}
        onChange={event => change({ line: event.target.value })}
      />
      <IconButton
        icon="close"
        iconSize={ICON_SIZE.inline}
        size="small"
        label={`Remove ${name}`}
        disabled={disabled}
        onClick={remove}
      />
    </li>
  )
}

export function CommandsField({
  document,
  errors,
  disabled,
  change,
}: {
  document: ConfigurationDocument
  errors: ConfigurationError[]
  disabled: boolean
  change({ document }: { document: ConfigurationDocument }): void
}) {
  const commands = recordOf({ value: document.commands })
  const names = Object.keys(commands)

  const freeName = () => {
    let number = names.length + 1

    while (names.includes(`command ${number}`)) {
      number++
    }

    return `command ${number}`
  }

  return (
    <>
      <ul aria-label="Commands" className="m-0 flex list-none flex-col gap-1.5 p-0 max-phone:gap-3.5">
        {names.map((
          name,
          index,
        ) => (
          <CommandRow
            key={index}
            name={name}
            line={String(commands[name])}
            disabled={disabled}
            rename={({ to }) => names.includes(to) || change({
              document: withCommandNames({
                document,
                rename: ({ name: old }) => old === name ? to : old,
              }),
            })}
            change={({ line }) => change({
              document: {
                ...document,
                commands: {
                  ...commands,
                  [name]: line,
                },
              },
            })}
            remove={() => change({
              document: withCommandNames({
                document,
                rename: ({ name: old }) => old === name ? undefined : old,
              }),
            })}
          />
        ))}
      </ul>
      {names.map(name => (
        <Mistakes
          key={name}
          errors={errorsAt({
            errors,
            pointer: `/commands/${pointerPart({ name })}`,
          })}
        />
      ))}
      <Button
        className="mt-1 -ml-2.25 text-muted"
        disabled={disabled}
        onClick={() => change({
          document: {
            ...document,
            commands: {
              ...commands,
              [freeName()]: '',
            },
          },
        })}
      ><Icon name="plus" size={ICON_SIZE.inline} />Add a command
      </Button>
    </>
  )
}
