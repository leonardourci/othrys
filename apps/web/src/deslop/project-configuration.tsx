import { useState } from 'react'
import type { ConfigurationFile, DeslopConfiguration, ReadConfiguration } from '#deslop/model.ts'
import type { Command } from '#web-connection/connection.ts'
import { receiveValue, updateValue, useCachedList } from '#web-shared/cached-list.ts'
import { ChipLink } from '#web-shared/ui/chip.tsx'
import { Button } from '#web-shared/ui/controls.tsx'
import { ConfigurationEditor, useConfigurationText } from './configuration-editor.tsx'
import { ReviewerSetting } from './configuration-reviewer.tsx'

const configurationKey = ({ project }: { project: string }) => `deslop-configuration:${project}`

function Editor({
  project,
  configuration,
  file,
  command,
  connected,
  notify,
}: {
  project: string
  configuration: ReadConfiguration
  file: ConfigurationFile
  command: Command
  connected: boolean
  notify({ text }: { text: string }): void
}) {
  const edited = useConfigurationText({
    project,
    owner: configurationKey({ project }),
    file,
    command,
    notify,
  })
  const {
    text,
    discard,
    errors,
    dirty,
    meanwhile,
    unreadable,
    view,
    setView,
    notes,
  } = edited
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
      updateValue<DeslopConfiguration>({
        key: configurationKey({ project }),
        update: ({ value = configuration }) => inRepository ? {
          ...value as ReadConfiguration,
          waiting: answer.waiting as ReadConfiguration['waiting'],
          waitingUnknown: false,
        } : answer.configuration as DeslopConfiguration,
      })
      discard()
    } catch (error) {
      notify({ text: (error as Error).message })
    } finally {
      setSaving(false)
    }
  }

  const count = notes.size || 1
  const { waiting } = configuration
  const saveTo = waiting ? `Add to #${waiting.number}` : 'Open a pull request'
  const ready = inRepository ? saveTo : 'Save'
  const saveLabel = saving ? 'Saving…' : ready
  const changes = `${count} ${count === 1 ? 'change' : 'changes'}, not saved yet`
  const status = errors.length
    ? `${errors.length} ${errors.length === 1 ? 'mistake' : 'mistakes'}, so nothing is saved`
    : `${meanwhile}${changes}`

  return (
    <>
      <ConfigurationEditor
        project={project}
        configuration={configuration}
        edited={edited}
        title={inRepository ? 'In the repository' : 'Only on this computer'}
        detail={inRepository ? 'The same for everyone. A change becomes a pull request.' : 'A change is saved at once.'}
        disabled={!connected || saving}
      >
        {unreadable && (
          <p role="alert" className="mx-0 mt-0 mb-2.5 bg-red/8 px-5 py-2.5 text-red">
            <b>{`${inRepository ? 'deslop.config.json' : 'config.json'} cannot be read.`}</b>
            {' No review can start here until it is repaired.'}
          </p>
        )}
        {inRepository && waiting && (
          <p className="mx-0 mt-0 mb-2.5 flex flex-wrap items-center gap-2 bg-gold-wash px-5 py-2.5">
            Waiting to be merged
            <ChipLink
              icon="github"
              href={waiting.url}
              target="_blank"
              rel="noreferrer"
            >{`#${waiting.number}`}
            </ChipLink>
            <span className="text-muted">Shown below as it will be then.</span>
          </p>
        )}
        {inRepository && configuration.waitingUnknown && (
          <p role="status" className="mx-0 mt-0 mb-2.5 bg-gold-wash px-5 py-2.5">
            GitHub did not answer, so a change that waits to be merged is not shown.
          </p>
        )}
      </ConfigurationEditor>
      {(dirty || errors.length > 0) && (
        <div className="sticky bottom-0 z-2 flex flex-wrap items-center gap-2 border-t border-line bg-surface px-5 py-2.5">
          <span role="status" className={`min-w-0 flex-1 ${errors.length ? 'text-red' : ''}`}>{status}</span>
          {dirty && view === 'visual' && <Button onClick={() => setView('json')}>Show the change</Button>}
          {dirty && <Button disabled={saving} onClick={discard}>Discard</Button>}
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

  const active = configuration.files.find(file => file.active && file.scope !== 'person')
  const file = active?.scope === 'project' ? {
    ...active,
    ...configuration.waiting,
  } : active
  const reviewer = configuration.schemas.person.properties?.reviewer

  return (
    <>
      {file && (
        <Editor
          key={file.scope}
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
