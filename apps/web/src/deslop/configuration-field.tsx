import { useState } from 'react'
import type { ConfigurationError, ConfigurationField } from '#deslop/model.ts'
import { AddMenu } from '#web-poleis/add-menu.tsx'
import { NameChips } from '#web-poleis/polis-chips.tsx'
import { Button, Input, Switch } from '#web-shared/ui/controls.tsx'
import { Segmented } from '#web-shared/ui/segmented.tsx'

export interface FieldControl {
  label: string
  field: ConfigurationField
  value: unknown
  disabled: boolean
  change({ value }: { value: unknown }): void
}

export function errorsAt({
  errors,
  pointer,
}: {
  errors: ConfigurationError[]
  pointer: string
}): ConfigurationError[] {
  return errors.filter(({ path }) => path === pointer || path.startsWith(`${pointer}/`))
}

export function Mistakes({ errors }: { errors: ConfigurationError[] }) {
  return errors.map(({
    path,
    message,
  }) => <p key={`${path} ${message}`} role="alert" className="mx-0 mt-1.5 mb-0 text-meta text-red">{message}</p>)
}

export function NameList({
  label,
  names,
  choices = [],
  other,
  icon,
  disabled,
  change,
}: {
  label: string
  names: string[]
  choices?: string[]
  other: boolean
  icon?: string
  disabled: boolean
  change({ names }: { names: string[] }): void
}) {
  const [
    query,
    setQuery,
  ] = useState('')
  const typed = query.trim()
  const free = choices.filter(choice => !names.includes(choice))
  const offered = other && typed && !names.includes(typed) && !free.includes(typed)
    ? [
      ...free,
      typed,
    ]
    : free

  return (
    <NameChips
      label={label}
      names={names}
      icon={icon}
      remove={disabled ? undefined : ({ name }) => change({
        names: names.filter(kept => kept !== name),
      })}
    >
      <AddMenu
        label={`Add to ${label}`}
        field={other ? 'Search or type a new one' : 'Search'}
        items={offered.map(name => ({
          key: name,
          title: name,
          detail: '',
        }))}
        query={query}
        filter={typed}
        empty={other ? 'Type a name.' : 'Nothing matches.'}
        disabled={disabled}
        change={({ query: next }) => setQuery(next)}
        add={({ key }) => change({
          names: [
            ...names,
            key,
          ],
        })}
      />
    </NameChips>
  )
}

const isNumber = ({ type }: ConfigurationField) => type === 'number' || type === 'integer'

function NumberInput({
  label,
  value,
  disabled,
  change,
}: Omit<FieldControl, 'field'>) {
  const shown = typeof value === 'number' ? String(value) : ''
  const [
    typed,
    setTyped,
  ] = useState<string>()

  const save = () => {
    const next = Number(typed)

    if (typed?.trim() && Number.isFinite(next) && next !== value) {
      change({ value: next })
    }

    setTyped(undefined)
  }

  return (
    <Input
      className="w-24 text-right"
      aria-label={label}
      inputMode="decimal"
      value={typed ?? shown}
      disabled={disabled}
      onChange={event => setTyped(event.target.value)}
      onBlur={save}
    />
  )
}

export function FieldValue({
  openJson,
  unit,
  ...control
}: FieldControl & {
  openJson(): void
  unit?: string
}) {
  const {
    label,
    field,
    value,
    disabled,
    change,
  } = control

  if (field.type === 'boolean') {
    return (
      <Switch
        label={label}
        quiet
        checked={value === true}
        disabled={disabled}
        onChange={({ value: on }) => change({ value: on })}
      />
    )
  }

  if (field.enum) {
    return (
      <Segmented
        label={label}
        value={String(value)}
        options={field.enum.map(option => ({
          value: option,
          label: option,
        }))}
        onChange={({ value: chosen }) => change({ value: chosen })}
      />
    )
  }

  if (isNumber(field)) {
    return (
      <span className="flex items-center gap-2">
        <NumberInput {...control} />
        {unit}
      </span>
    )
  }

  if (field.type === 'string') {
    return (
      <Input
        className="w-full font-mono text-code"
        aria-label={label}
        value={typeof value === 'string' ? value : ''}
        disabled={disabled}
        onChange={event => change({ value: event.target.value || undefined })}
      />
    )
  }

  if (field.type === 'array' && field.items?.type === 'string') {
    return (
      <NameList
        label={label}
        names={Array.isArray(value) ? value.map(String) : []}
        choices={field.items.choices}
        other
        disabled={disabled}
        change={({ names }) => change({ value: names.length ? names : undefined })}
      />
    )
  }

  return (
    <div className="flex flex-col items-start gap-1.5">
      {value !== undefined && <pre className="m-0 max-w-full overflow-x-auto font-mono text-code text-muted">{JSON.stringify(value)}</pre>}
      <Button className="-ml-2.25 text-muted" onClick={openJson}>Change it in JSON</Button>
    </div>
  )
}
