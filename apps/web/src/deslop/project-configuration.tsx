import { useEffect, useMemo, useState } from 'react'
import type { ConfigurationCheck, ConfigurationError, ConfigurationField, ConfigurationFile, DeslopConfiguration } from '#deslop/model.ts'
import type { Command } from '#web-connection/connection.ts'
import { changedLines } from '#web-settings/json-changes.ts'
import { JsonField } from '#web-settings/json-field.tsx'
import { receiveValue, useCachedList } from '#web-shared/cached-list.ts'
import { ChipLink } from '#web-shared/ui/chip.tsx'
import { Button } from '#web-shared/ui/controls.tsx'
import { Disclosure } from '#web-shared/ui/disclosure-control.tsx'
import { Segmented } from '#web-shared/ui/segmented.tsx'
import { SettingRow } from '#web-shared/ui/setting-row.tsx'
import { CommandsField, recordOf, type ConfigurationDocument } from './configuration-commands.tsx'
import { errorsAt, FieldValue, Mistakes } from './configuration-field.tsx'
import { KindsField } from './configuration-kinds.tsx'
import { ReviewerSetting } from './configuration-reviewer.tsx'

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

type Ready = Extract<DeslopConfiguration, { files: unknown }>

const configurationKey = ({ project }: { project: string }) => `deslop-configuration:${project}`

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

function useCheckedText({
  project,
  file,
  command,
  notify,
}: {
  project: string
  file: ConfigurationFile
  command: Command
  notify({ text }: { text: string }): void
}) {
  const saved = file.text ?? ''
  const [
    text,
    setText,
  ] = useState(saved)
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
    [text],
  )

  return {
    saved,
    text,
    setText,
    errors,
    dirty,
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
  configuration: Ready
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
        unit={name.endsWith('Minutes') ? 'minutes' : undefined}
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
  configuration: Ready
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

function Editor({
  project,
  configuration,
  file,
  command,
  connected,
  notify,
}: {
  project: string
  configuration: Ready
  file: ConfigurationFile
  command: Command
  connected: boolean
  notify({ text }: { text: string }): void
}) {
  const {
    saved,
    text,
    setText,
    errors,
    dirty,
  } = useCheckedText({
    project,
    file,
    command,
    notify,
  })
  const document = documentOf({ text })
  const before = useMemo(
    () => documentOf({ text: saved }) ?? {},
    [saved],
  )
  const [
    view,
    setView,
  ] = useState(document ? 'visual' : 'json')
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
  const inRepository = file.scope === 'project'
  const [
    saving,
    setSaving,
  ] = useState(false)

  const save = async () => {
    setSaving(true)

    try {
      const answer = await command({
        name: 'deslop-configuration',
        args: inRepository ? [
          'propose',
          project,
          text,
          file.sha256 ?? '',
        ] : [
          'write',
          project,
          file.scope,
          text,
          file.sha256 ?? 'none',
        ],
      })
      const proposed = answer.proposed as Ready['proposed'][number] | undefined
      receiveValue({
        key: configurationKey({ project }),
        value: proposed ? {
          ...configuration,
          proposed: [
            ...configuration.proposed.filter(({ url }) => url !== proposed.url),
            proposed,
          ],
        } : answer.configuration as DeslopConfiguration,
      })

      if (proposed) {
        setText(saved)
      }
    } catch (error) {
      notify({ text: (error as Error).message })
    } finally {
      setSaving(false)
    }
  }

  const count = notes.size || 1
  const working = inRepository ? 'Opening a pull request…' : 'Saving…'
  const ready = inRepository ? 'Open a pull request' : 'Save'
  const saveLabel = saving ? working : ready
  const status = errors.length
    ? `${errors.length} ${errors.length === 1 ? 'mistake' : 'mistakes'}, so nothing is saved`
    : `${count} ${count === 1 ? 'change' : 'changes'}, not saved yet`

  return (
    <>
      <div className="flex items-center gap-2.5 border-t border-line px-5 pt-3.5 pb-2.5">
        <h3 className="m-0 min-w-0 flex-1 text-ui font-bold">
          {inRepository ? 'In the repository' : 'Only on this computer'}
          <span className="block text-meta font-normal text-muted">
            {inRepository ? 'The same for everyone. A change becomes a pull request.' : 'A change is saved at once.'}
          </span>
        </h3>
        <Segmented
          label="Show the configuration as"
          value={view}
          options={VIEWS}
          onChange={({ value }) => setView(value === 'visual' && !document ? 'json' : value)}
        />
      </div>
      {configuration.proposed.map(({
        url,
        number,
      }) => (
        <p key={url} className="mx-0 mt-0 mb-2.5 flex flex-wrap items-center gap-2 bg-gold-wash px-5 py-2.5">
          A change waits in
          <ChipLink
            icon="github"
            href={url}
            target="_blank"
            rel="noreferrer"
          >{`#${number}`}
          </ChipLink>
          <span className="text-muted">It counts once it is merged.</span>
        </p>
      ))}
      {view === 'visual' && document ? (
        <Fields
          configuration={configuration}
          document={document}
          before={before}
          errors={errors}
          disabled={!connected}
          change={({ document: next }) => setText(textOf({ document: next }))}
          openJson={() => setView('json')}
        />
      ) : (
        <div className="px-5 pb-4">
          <JsonField
            key={view}
            label={`${project} configuration text`}
            lines={text.replace(
              /\n$/,
              '',
            ).split('\n')}
            notes={notes}
            mistakes={mistakes}
            first={text}
            startAt={firstChange}
            disabled={!connected}
            onChange={({ text: typed }) => setText(typed)}
          />
          <Mistakes errors={errors.filter(({ line }) => line === undefined)} />
        </div>
      )}
      {(dirty || errors.length > 0) && (
        <div className="sticky bottom-0 z-2 flex flex-wrap items-center gap-2 border-t border-line bg-surface px-5 py-2.5">
          <span role="status" className={`min-w-0 flex-1 ${errors.length ? 'text-red' : ''}`}>{status}</span>
          {dirty && view === 'visual' && <Button onClick={() => setView('json')}>Show the change</Button>}
          {dirty && <Button disabled={saving} onClick={() => setText(saved)}>Discard</Button>}
          {dirty && (
            <Button
              variant="primary"
              disabled={!connected || saving || errors.length > 0}
              onClick={() => void save()}
            >{saveLabel}
            </Button>
          )}
        </div>
      )}
    </>
  )
}

export function ProjectConfiguration({
  project,
  command,
  connected,
  notify,
}: {
  project: string
  command: Command
  connected: boolean
  notify({ text }: { text: string }): void
}) {
  const {
    value: configuration,
    error,
  } = useCachedList<DeslopConfiguration>({
    key: configurationKey({ project }),
    connected,
    open: true,
    fetch: async () => (await command({
      name: 'deslop-configuration',
      args: [
        'read',
        project,
      ],
    })).configuration as DeslopConfiguration,
  })

  if (!configuration) {
    return <p role="status" className="m-0 border-t border-line px-5 py-4 text-muted">{error ?? 'Reading its configuration…'}</p>
  }

  if (!('files' in configuration)) {
    return <p className="m-0 border-t border-line px-5 py-4 text-muted">Its configuration can be seen and changed here once the project has a newer deslop.</p>
  }

  const file = configuration.files.find(({
    scope,
    active,
  }) => active && scope !== 'person')

  const reviewer = configuration.schemas.person.properties?.reviewer

  return (
    <>
      {file && (
        <Editor
          key={file.sha256}
          project={project}
          configuration={configuration}
          file={file}
          command={command}
          connected={connected}
          notify={notify}
        />
      )}
      {reviewer && (
        <section aria-label="Yours" className="border-t border-line settings-columns">
          <h3 className="mx-0 mt-0 mb-0 px-5 pt-3.5 text-ui font-bold">
            Yours
            <span className="block text-meta font-normal text-muted">On this computer, for all projects. A change is saved at once.</span>
          </h3>
          <ReviewerSetting
            project={project}
            configuration={configuration}
            field={reviewer}
            command={command}
            disabled={!connected}
            saved={({ configuration: next }) => receiveValue({
              key: configurationKey({ project }),
              value: next,
            })}
            notify={notify}
          />
        </section>
      )}
    </>
  )
}
