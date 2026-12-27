import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { settingUnit } from '#deslop/setting-unit.ts'
import type { ConfigurationCheck, ConfigurationError, ConfigurationField, ConfigurationFile, ReadConfiguration } from '#deslop/model.ts'
import type { Command } from '#web-connection/connection.ts'
import { changedLines } from '#web-settings/json-changes.ts'
import { JsonField } from '#web-settings/json-field.tsx'
import { markUnfinished } from '#web-shared/unfinished.ts'
import { Disclosure } from '#web-shared/ui/disclosure-control.tsx'
import { Segmented } from '#web-shared/ui/segmented.tsx'
import { SettingRow } from '#web-shared/ui/setting-row.tsx'
import { CommandsField, recordOf, type ConfigurationDocument } from './configuration-commands.tsx'
import { errorsAt, FieldValue, Mistakes } from './configuration-field.tsx'
import { KindsField } from './configuration-kinds.tsx'

const CHECK_AFTER_MS = 300
const FIRST_SETTINGS = [
  'ciTimeoutMinutes',
  'agentTimeoutMinutes',
  'publishLocal',
]
const OWN_EDITORS = [
  'commands',
  'kinds',
]
const ICONS: Record<string, string> = {
  commands: 'terminal',
  kinds: 'file',
  limits: 'waiting',
  github: 'github',
  reviewer: 'model',
}
const VIEWS = [
  {
    value: 'visual',
    label: 'Visual',
    icon: 'show',
  },
  {
    value: 'json',
    label: 'JSON',
    icon: 'json',
  },
]

type View = 'visual' | 'json'

function documentOf({ text }: { text: string }): ConfigurationDocument | undefined {
  try {
    return recordOf({ value: JSON.parse(text) })
  } catch {
    return undefined
  }
}

const textOf = ({ document }: { document: ConfigurationDocument }) => `${JSON.stringify(
  document,
  null,
  2,
)}\n`

interface Typed {
  text: string
  over: string
  moved?: boolean
}

// What was typed, put onto a file that changed meanwhile, so that saving takes nothing away from it.
function ontoNewer({
  typed,
  saved,
}: {
  typed: Typed
  saved: string
}): Typed | undefined {
  const before = documentOf({ text: typed.over })
  const mine = documentOf({ text: typed.text })
  const newer = documentOf({ text: saved })

  if (!before || !mine || !newer) {
    return typed
  }

  const next = { ...newer }

  for (const name of new Set([
    ...Object.keys(before),
    ...Object.keys(mine),
  ])) {
    const changed = JSON.stringify(mine[name]) !== JSON.stringify(before[name])

    if (changed && name in mine) {
      next[name] = mine[name]
    } else if (changed) {
      delete next[name]
    }
  }

  const text = textOf({ document: next })

  return text === saved ? undefined : {
    text,
    over: saved,
    moved: true,
  }
}

const unsaved = new Map<string, Typed>()

function useTyped({
  owner,
  saved,
}: {
  owner: string
  saved: string
}) {
  const [
    typed,
    setTyped,
  ] = useState(unsaved.get(owner))
  const [
    round,
    setRound,
  ] = useState(0)

  const keep = ({ next }: { next?: Typed }) => {
    if (next) {
      unsaved.set(
        owner,
        next,
      )
    } else {
      unsaved.delete(owner)
    }

    markUnfinished({
      owner,
      finished: next === undefined,
    })
    setTyped(next)
  }

  const startAgain = () => setRound(current => current + 1)
  useEffect(
    () => {
      const before = unsaved.get(owner)

      if (before && before.over !== saved) {
        keep({
          next: ontoNewer({
            typed: before,
            saved,
          }),
        })
      }

      startAgain()
    },
    [saved],
  )
  const replaces = typed !== undefined && typed.over !== saved
  const movedNote = typed?.moved ? 'The file changed meanwhile, and yours is on top of it. ' : ''

  return {
    text: typed?.text ?? saved,
    meanwhile: replaces
      ? 'The file changed meanwhile, and saving puts yours in its place. '
      : movedNote,
    round,
    setText: ({ text }: { text: string }) => keep({
      next: text === saved ? undefined : {
        text,
        over: typed?.over ?? saved,
        moved: typed?.moved,
      },
    }),
    discard: () => {
      keep({})
      startAgain()
    },
  }
}

export function useConfigurationText({
  project,
  owner,
  file,
  startView = 'visual',
  command,
  notify,
}: {
  project: string
  owner: string
  file: Pick<ConfigurationFile, 'text' | 'errors'>
  startView?: View
  command: Command
  notify({ text }: { text: string }): void
}) {
  const saved = file.text ?? ''
  const {
    text,
    meanwhile,
    round,
    setText,
    discard,
  } = useTyped({
    owner,
    saved,
  })
  const [
    errors,
    setErrors,
  ] = useState<ConfigurationError[]>(file.errors)
  const dirty = text !== saved
  useEffect(
    () => {
      if (!dirty) {
        setErrors(file.errors)

        return
      }

      let current = true
      const timer = setTimeout(
        () => {
          command({
            name: 'deslop-configuration',
            args: [
              'check',
              project,
              'project',
              text,
            ],
          }).then(
            answer => {
              if (current) {
                setErrors((answer.check as ConfigurationCheck).errors)
              }
            },
            (error: Error) => notify({ text: error.message }),
          )
        },
        CHECK_AFTER_MS,
      )

      return () => {
        current = false
        clearTimeout(timer)
      }
    },
    [
      text,
      file.errors,
    ],
  )

  const document = documentOf({ text })
  const before = useMemo(
    () => documentOf({ text: saved }) ?? {},
    [saved],
  )
  const [
    view,
    setView,
  ] = useState<View>(document ? startView : 'json')
  const notes = useMemo(
    () => changedLines({
      saved,
      typed: text,
    }),
    [
      saved,
      text,
    ],
  )

  return {
    text,
    setText,
    discard,
    meanwhile,
    round,
    errors,
    dirty,
    document,
    before,
    view,
    setView,
    notes,
  }
}

function Setting({
  name,
  field,
  configuration,
  document,
  before,
  errors,
  disabled,
  change,
  openJson,
}: {
  name: string
  field: ConfigurationField
  configuration: ReadConfiguration
  document: ConfigurationDocument
  before: ConfigurationDocument
  errors: ConfigurationError[]
  disabled: boolean
  change({ document }: { document: ConfigurationDocument }): void
  openJson(): void
}) {
  const label = field.title ?? name
  const value = document[name] ?? field.default
  const wins = configuration.sources[`/${name}`]?.scope === 'person'
  const mine = wins ? ` Yours is ${JSON.stringify(configuration.effective?.[name])} and wins.` : ''

  return (
    <SettingRow
      icon={ICONS[field['x-deslop-group'] ?? ''] ?? 'lint'}
      label={label}
      description={`${field.description ?? ''}${mine}`}
      changed={JSON.stringify(document[name]) !== JSON.stringify(before[name])}
    >
      <FieldValue
        label={label}
        field={field}
        value={value}
        disabled={disabled}
        change={({ value: next }) => {
          const kept = Object.entries({
            ...document,
            [name]: next,
          }).filter(([
            , entry,
          ]) => entry !== undefined)
          change({ document: Object.fromEntries(kept) })
        }}
        openJson={openJson}
        unit={settingUnit({ name })}
      />
      <Mistakes
        errors={errorsAt({
          errors,
          pointer: `/${name}`,
        })}
      />
    </SettingRow>
  )
}

function Fields({
  configuration,
  document,
  before,
  errors,
  disabled,
  change,
  openJson,
}: {
  configuration: ReadConfiguration
  document: ConfigurationDocument
  before: ConfigurationDocument
  errors: ConfigurationError[]
  disabled: boolean
  change({ document }: { document: ConfigurationDocument }): void
  openJson(): void
}) {
  const settings = configuration.schemas.project.properties ?? {}
  const rest = Object.keys(settings).filter(name => ![
    ...OWN_EDITORS,
    ...FIRST_SETTINGS,
  ].includes(name))
  const unknown = errors.filter(({ path }) => path && !(path.split('/')[1]! in settings))
  const setting = ({ name }: { name: string }) => settings[name] && (
    <Setting
      key={name}
      name={name}
      field={settings[name]}
      configuration={configuration}
      document={document}
      before={before}
      errors={errors}
      disabled={disabled}
      change={change}
      openJson={openJson}
    />
  )
  const isChanged = ({ name }: { name: string }) =>
    JSON.stringify(document[name]) !== JSON.stringify(before[name])

  return (
    <div className="settings-columns [&>:first-child]:border-t-0">
      {settings.commands && (
        <SettingRow
          icon="terminal"
          label={settings.commands.title ?? 'Commands'}
          description={settings.commands.description ?? ''}
          changed={isChanged({ name: 'commands' })}
        >
          <CommandsField
            document={document}
            errors={errors}
            disabled={disabled}
            change={change}
          />
        </SettingRow>
      )}
      {settings.kinds && (
        <SettingRow
          icon="file"
          label={settings.kinds.title ?? 'Kinds of change'}
          description={settings.kinds.description ?? ''}
          changed={isChanged({ name: 'kinds' })}
        >
          <KindsField
            document={document}
            commands={Object.keys(recordOf({ value: document.commands }))}
            field={settings.kinds}
            errors={errors}
            disabled={disabled}
            change={change}
            openJson={openJson}
          />
        </SettingRow>
      )}
      {FIRST_SETTINGS.map(name => setting({ name }))}
      <Disclosure className="border-t border-subtle px-5 py-4" title={<span className="text-muted">{`${rest.length} more settings`}</span>}>
        <div className="-mx-5">{rest.map(name => setting({ name }))}</div>
      </Disclosure>
      <div className="px-5 pb-3"><Mistakes errors={unknown} /></div>
    </div>
  )
}

export function ConfigurationEditor({
  project,
  configuration,
  edited,
  title,
  detail,
  disabled,
  children,
}: {
  project: string
  configuration: ReadConfiguration
  edited: ReturnType<typeof useConfigurationText>
  title: string
  detail: string
  disabled: boolean
  children?: ReactNode
}) {
  const {
    text,
    setText,
    errors,
    document,
    before,
    view,
    setView,
    notes,
    round,
  } = edited
  const mistakes = new Map(errors.flatMap(({
    line,
    message,
  }) => line === undefined ? [] : [
    [
      line - 1,
      message,
    ] as const,
  ]))
  const firstChange = [...notes.keys()][0]

  return (
    <>
      <div className="flex items-center gap-2.5 border-t border-line px-5 pt-3.5 pb-2.5">
        <h3 className="m-0 min-w-0 flex-1 text-ui font-bold">
          {title}
          <span className="block text-meta font-normal text-muted">{detail}</span>
        </h3>
        <Segmented
          label="Show the configuration as"
          value={view}
          options={VIEWS}
          onChange={({ value }) => setView(value === 'visual' && document ? 'visual' : 'json')}
        />
      </div>
      {children}
      {view === 'visual' && document ? (
        <Fields
          configuration={configuration}
          document={document}
          before={before}
          errors={errors}
          disabled={disabled}
          change={({ document: next }) => setText({ text: textOf({ document: next }) })}
          openJson={() => setView('json')}
        />
      ) : (
        <div className="px-5 pb-4">
          <JsonField
            key={round}
            label={`${project} configuration text`}
            lines={text.replace(
              /\n$/,
              '',
            ).split('\n')}
            notes={notes}
            mistakes={mistakes}
            first={text}
            startAt={firstChange}
            disabled={disabled}
            onChange={setText}
          />
          <Mistakes errors={errors.filter(({ line }) => line === undefined)} />
        </div>
      )}
    </>
  )
}
