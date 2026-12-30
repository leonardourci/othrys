import { useSessionView, sessionViewKey, forgetSessionView } from '#web-app/session-view.ts'
import { useTaskEditorFocus } from './task-view.ts'
import { useEffect, useRef, useSyncExternalStore } from 'react'
import type { Card } from '#tasks/model.ts'
import type { AgentConfig } from '#workers/model.ts'
import { Button, Input } from '#web-shared/ui/controls.tsx'
import { IconButton } from '#web-shared/ui/icon-button.tsx'
import { Icon } from '#web-shared/icons.tsx'
import { ComposerField } from '#web-chat/composer-field.tsx'
import { useChatDrafts } from '#web-chat/chat-drafts.ts'
import { hasPendingImage } from '#web-chat/draft.ts'
import { useCardAgent, RepositoryPicker, type RepositoryOption } from '#web-agents/card-agent.tsx'
import { CommandFailure } from '#web-shared/pending-intents.ts'
import type { Command } from '#web-connection/connection.ts'
import { DESCRIPTION_LIMIT_MESSAGE, descriptionExceedsLimit, INSTRUCTIONS_LABEL, taskDescription } from './description.ts'
import { AgentStartLabel, StartComposer, StartControl } from './start-control.tsx'
import { useClickAway } from './click-away.ts'

const OWNER_SAVED = 'saved by the owner'
const DERIVED_TITLE_LENGTH = 80

const AGENT_FLAGS = [
  'account',
  'model',
  'effort',
] as const

const startArgs = ({ agent }: { agent: AgentConfig }) => [
  '--start',
  '--harness',
  agent.harness,
  ...AGENT_FLAGS.flatMap(field => agent[field] ? [
    `--${field}`,
    agent[field],
  ] : []),
]

const cardTitle = ({
  title,
  text,
}: {
  title: string
  text: string
}) => title.trim() || (text.trim().split('\n')[0] ?? '').slice(
  0,
  DERIVED_TITLE_LENGTH,
).trim()

export function TaskCreate({
  titanId,
  storageIdentity,
  group,
  version,
  project,
  repositories = [],
  parent,
  before,
  command,
  connected,
  submitted,
  reopen,
  savedCard,
  close,
  notify,
}: {
  titanId: string
  version: number
  storageIdentity: string
  group: string
  project?: string
  repositories?: RepositoryOption[]
  parent?: string
  before?: {
    task: string
    repositories: string[]
  }
  command: Command
  connected: boolean
  submitted({ away }: { away: boolean }): void
  reopen({ attempt }: { attempt: string }): void
  savedCard({ attempt }: { attempt: string }): Card | undefined
  close(): void
  notify({ text }: { text: string }): void
}) {
  const formId = `${storageIdentity}:${group}:${parent ?? ''}`
  const viewKey = ({ field }: { field: string }) => sessionViewKey({
    scope: 'create',
    id: formId,
    field,
  })
  const [
    title,
    setTitle,
    titleView,
  ] = useSessionView({
    key: viewKey({ field: 'title' }),
    initial: '',
  })
  const [
    description,
    setDescription,
    descriptionView,
  ] = useSessionView({
    key: viewKey({ field: 'description' }),
    initial: '',
  })
  const [
    prompting,
    setPrompting,
  ] = useSessionView({
    key: viewKey({ field: 'prompting' }),
    initial: false,
  })
  const [
    chosenProject,
    chooseProject,
  ] = useSessionView({
    key: sessionViewKey({
      scope: 'create-project',
      id: `${storageIdentity}:${group}`,
      field: 'project',
    }),
    initial: '',
  })
  const grouped = repositories.length > 1
  const repository = grouped && repositories.some(option => option.value === chosenProject)
    ? chosenProject : repositories[0]?.value
  const cardProject = grouped ? repository : project
  const [
    attempt,
    setAttempt,
    attemptView,
  ] = useSessionView({
    key: viewKey({ field: 'attempt' }),
    initial: crypto.randomUUID(),
  })
  const saved = savedCard({ attempt })
  const typedDescription = taskDescription({ text: description })
  const typedTitle = cardTitle({
    title,
    text: typedDescription,
  })
  const holdsSaved = !!saved && saved.title === typedTitle && (saved.brief ?? '') === typedDescription
  const typedAnother = !holdsSaved && !!typedTitle
  // The server may still refuse the card, so its text and id stay until another one is typed.
  const unconfirmed = !!saved && !saved.updatedAt && !typedAnother
  useEffect(
    () => {
      if (!saved || unconfirmed) {
        return
      }

      if (holdsSaved) {
        setTitle('')
        setDescription('')
        setPrompting(false)
      }

      setAttempt(crypto.randomUUID())
    },
    [
      saved,
      holdsSaved,
      unconfirmed,
    ],
  )
  const area = useRef<HTMLElement>(null)
  const titleField = useRef<HTMLTextAreaElement>(null)
  useTaskEditorFocus({
    titanId,
    id: `new:${attempt}`,
    version,
    field: titleField,
  })
  const {
    agent,
    settings,
  } = useCardAgent({
    identity: attempt,
    command,
    connected,
  })
  const drafts = useChatDrafts({
    titanId,
    chat: `task:${attempt}`,
    commentsKey: `${storageIdentity}:task:${attempt}:comments`,
    command,
    connected,
  })
  const prompt = useSyncExternalStore(
    drafts.subscribe,
    () => drafts.read().text,
  )
  const imagesLoading = hasPendingImage({ text: description })
  const descriptionTooLong = descriptionExceedsLimit({ text: description })
  const written = [
    title,
    description,
    prompt,
  ].some(text => text.trim())
  const sameGroup = before && (cardProject
    ? before.repositories.includes(cardProject) : !before.repositories.length)
  const beforeTask = sameGroup ? before.task : undefined
  const unavailable = imagesLoading || descriptionTooLong

  const forgetForm = () => {
    for (const field of [
      'title',
      'description',
      'prompting',
      'attempt',
    ]) {
      forgetSessionView({ key: viewKey({ field }) })
    }
  }

  const submit = async ({
    start = false,
    text = '',
    away = false,
  }: {
    start?: boolean
    text?: string
    away?: boolean
  } = {}) => {
    const savedDescription = taskDescription({ text: description })
    const name = cardTitle({
      title,
      text: savedDescription || text || prompt,
    })

    if (unavailable || !name) {
      return
    }

    const args = [
      'create',
      '--title',
      name,
      ...savedDescription ? [`--brief=${savedDescription}`] : [],
      ...cardProject ? [
        '--project',
        cardProject,
      ] : [],
      ...beforeTask ? [
        '--before',
        beforeTask,
      ] : [],
      ...parent ? [
        '--parent',
        parent,
      ] : [],
      ...start ? startArgs({ agent }) : [
        '--no-start',
        '--reason',
        OWNER_SAVED,
      ],
      ...text ? [`--prompt=${text}`] : [],
      '--event-id',
      attempt,
    ]

    if (grouped && repository) {
      chooseProject(repository)
    }

    // A reload must find the card this attempt saved, so the id is stored before it is sent.
    attemptView.flush()
    const saving = command({
      name: 'task',
      args,
    })
    const submittedDraft = drafts.read()
    submitted({ away })

    try {
      await saving
    } catch (error) {
      if (!(error instanceof CommandFailure) || error.outcome === 'refused') {
        if (text && !drafts.read().text.trim()) {
          drafts.setDraft({ text })
        }

        reopen({ attempt })
      }

      notify({ text: error instanceof Error ? error.message : String(error) })

      return
    }

    const unchanged = attemptView.snapshot() === attempt && titleView.snapshot() === title
      && descriptionView.snapshot() === description

    if (unchanged) {
      forgetForm()
    }

    if (text && drafts.read().id === submittedDraft.id) {
      drafts.setDraft({ text: '' })
      drafts.flush()
    }
  }

  const leave = () => {
    if (written) {
      void submit({ away: true })
    } else {
      forgetForm()
      close()
    }
  }

  useClickAway({
    area,
    away: leave,
  })

  return (
    <section
      ref={area}
      className="task-create flex shrink-0 flex-col gap-2 rounded-card border border-line bg-surface p-3"
      aria-label={parent ? 'New subtask' : 'New task'}
      onKeyDown={event => {
        if (event.key === 'Escape') {
          event.stopPropagation()
          close()
        }
      }}
    >
      <div className="flex items-center justify-between">
        <span className="text-meta text-muted">{parent ? 'New subtask' : 'New task'}</span>
        <IconButton
          icon="close"
          label="Close"
          size="small"
          onClick={close}
        />
      </div>
      <Input
        ref={titleField}
        aria-label="Task title"
        placeholder="Task title"
        value={title}
        onChange={event => setTitle(event.target.value)}
      />
      {grouped && repository && (
        <RepositoryPicker
          value={repository}
          repositories={repositories}
          change={({ value }) => chooseProject(value)}
        />
      )}
      <span className="eyebrow">{INSTRUCTIONS_LABEL}</span>
      <ComposerField
        label={INSTRUCTIONS_LABEL}
        placeholder="What should happen?"
        value={description}
        change={({ text }) => setDescription(text)}
      />
      {descriptionTooLong && <p className="muted small">{DESCRIPTION_LIMIT_MESSAGE}</p>}
      {prompting ? (
        <StartComposer
          titanId={titanId}
          storageIdentity={storageIdentity}
          card={`task:${attempt}`}
          title={title}
          description={description}
          project={cardProject}
          drafts={drafts}
          settings={settings}
          unavailable={unavailable}
          start={({ text }) => submit({
            start: true,
            text,
          })}
          back={() => setPrompting(false)}
          command={command}
          notify={notify}
        />
      ) : (
        <div className="flex flex-wrap items-center justify-end gap-2 max-phone:justify-start">
          <Button
            variant="surface"
            aria-label="Save task"
            disabled={unavailable || !written}
            onClick={() => void submit()}
          ><Icon name="save" />Save
          </Button>
          <StartControl
            label={(
              <AgentStartLabel
                agent={agent}
                command={command}
                connected={connected}
              />
            )}
            disabled={unavailable || !written}
            start={() => void submit({ start: true })}
            prompt={() => setPrompting(true)}
          />
        </div>
      )}
    </section>
  )
}
