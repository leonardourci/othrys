import { useState } from 'react'
import type { SetUpProposal } from '#deslop/model.ts'
import type { Command } from '#web-connection/connection.ts'
import { useCachedList } from '#web-shared/cached-list.ts'
import { Button } from '#web-shared/ui/controls.tsx'
import { Segmented } from '#web-shared/ui/segmented.tsx'
import { kindsOf, recordOf } from './configuration-commands.tsx'
import { ConfigurationEditor, useConfigurationText } from './configuration-editor.tsx'

const setUpKey = ({ project }: { project: string }) => `deslop-set-up:${project}`

const PLACES = [
  {
    value: 'repository',
    label: 'In the repository',
  },
  {
    value: 'computer',
    label: 'Only on this computer',
  },
]
const RESULTS = {
  repository: {
    detail: 'Everyone who works on it gets it. A small task installs deslop and opens the pull request.',
    button: 'Open a pull request',
    working: 'Starting a task…',
  },
  computer: {
    detail: 'The repository stays as it is. deslop is installed here if it is missing.',
    button: 'Save',
    working: 'Saving…',
  },
}

function Found({
  proposal,
  show,
}: {
  proposal: SetUpProposal
  show({ view }: { view: 'json' }): void
}) {
  const document = recordOf({ value: JSON.parse(proposal.text) })
  const whyOf = ({ value }: { value: unknown }) =>
    proposal.reasons.find(reason => reason.value === value)?.because
  const checks = new Set(kindsOf({ document }).flatMap(kind => kind.checks as string[]))
  const rows = [
    ...Object.entries(recordOf({ value: document.commands })).map(([
      name,
      line,
    ]) => ({
      name,
      value: <code className="font-mono text-code break-words">{String(line)}</code>,
      why: whyOf({ value: line }),
    })),
    ...[...checks].map(check => ({
      name: 'Waits for',
      value: check,
      why: whyOf({ value: check }),
    })),
  ]

  return (
    <div className="border-t border-line px-5 py-4">
      <h3 className="m-0 text-ui font-bold">This is what deslop would use</h3>
      <p className="mx-0 mt-1 mb-3 text-muted">It looked at the project. Nothing is changed yet.</p>
      <dl aria-label="What deslop found" className="m-0">
        {rows.map(({
          name,
          value,
          why,
        }) => (
          <div key={`${name} ${why}`} className="flex flex-wrap items-baseline gap-x-2.5 border-t border-subtle py-2">
            <dt className="font-bold">{name}</dt>
            <dd className="m-0 min-w-0 flex-1">{value}</dd>
            <dd className="m-0 text-meta text-muted max-phone:w-full">{why}</dd>
          </div>
        ))}
      </dl>
      {proposal.warnings.map(warning => <p key={warning} className="mx-0 mt-2 mb-0 text-gold">{warning}</p>)}
      <Button className="mt-2 -ml-2.25 text-muted" onClick={() => show({ view: 'json' })}>Show the file</Button>
    </div>
  )
}

function Proposal({
  project,
  proposal,
  command,
  accept,
  connected,
  notify,
}: {
  project: string
  proposal: SetUpProposal
  command: Command
  accept({
    text,
    here,
  }: {
    text: string
    here: boolean
  }): Promise<boolean>
  connected: boolean
  notify({ text }: { text: string }): void
}) {
  const [
    place,
    setPlace,
  ] = useState<keyof typeof RESULTS>('repository')
  const [
    editing,
    setEditing,
  ] = useState(false)
  const [
    saving,
    setSaving,
  ] = useState(false)
  const edited = useConfigurationText({
    project,
    owner: setUpKey({ project }),
    file: {
      text: proposal.text,
      errors: [],
    },
    command,
    notify,
  })
  const {
    text,
    errors,
    dirty,
    discard,
    setView,
  } = edited
  const changing = editing || dirty
  const mistakes = `${errors.length} ${errors.length === 1 ? 'mistake' : 'mistakes'}, so nothing is saved`
  const {
    detail,
    button,
    working,
  } = RESULTS[place]

  return (
    <div className="flex min-h-full flex-col">
      {changing ? (
        <ConfigurationEditor
          project={project}
          configuration={proposal.configuration}
          edited={edited}
          title="What deslop would use"
          detail="Nothing is changed yet."
          disabled={!connected || saving}
        />
      ) : (
        <Found
          proposal={proposal}
          show={({ view }) => {
            setView(view)
            setEditing(true)
          }}
        />
      )}
      <div className="sticky bottom-0 z-2 mt-auto flex flex-wrap items-center gap-2 border-t border-line bg-surface px-5 py-2.5">
        <Segmented
          label="Where it is kept"
          value={place}
          options={PLACES}
          onChange={({ value }) => setPlace(value as keyof typeof RESULTS)}
        />
        <span role="status" className={`min-w-0 basis-full ${errors.length ? 'text-red' : 'text-muted'}`}>
          {errors.length ? mistakes : detail}
        </span>
        <span className="ml-auto flex gap-2">
          {dirty && <Button disabled={saving} onClick={discard}>Discard</Button>}
          {!changing && <Button onClick={() => setEditing(true)}>Change something first</Button>}
          <Button
            variant="primary"
            disabled={!connected || saving || errors.length > 0}
            onClick={async () => {
              setSaving(true)
              const accepted = await accept({
                text,
                here: place === 'computer',
              })
              setSaving(false)

              if (accepted) {
                discard()
              }
            }}
          >{saving ? working : button}
          </Button>
        </span>
      </div>
    </div>
  )
}

export function ProjectSetUp({
  project,
  command,
  accept,
  connected,
  notify,
}: Omit<Parameters<typeof Proposal>[0], 'proposal'>) {
  const {
    value: proposal,
    error,
  } = useCachedList<SetUpProposal>({
    key: setUpKey({ project }),
    connected,
    open: true,
    fetch: async () => (await command({
      name: 'deslop-configuration',
      args: [
        'set-up',
        project,
      ],
    })).proposal as SetUpProposal,
  })

  if (!proposal) {
    return <p role="status" className="m-0 px-5 py-4 text-muted">{error ?? 'deslop looks at the project. The first time this takes a little longer, because it is downloaded.'}</p>
  }

  return (
    <Proposal
      key={proposal.text}
      project={project}
      proposal={proposal}
      command={command}
      accept={accept}
      connected={connected}
      notify={notify}
    />
  )
}
