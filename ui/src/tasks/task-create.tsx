import { useSessionView, sessionViewKey, forgetSessionView } from '#web-app/session-view.ts'
import { useTaskEditorFocus } from './task-view.ts'
import { useRef, useSyncExternalStore } from 'react'
import type { AgentConfig } from '#workers/model.ts'
import { Button, Input } from '#web-shared/ui/controls.tsx'
import { IconButton } from '#web-shared/ui/icon-button.tsx'
import { Icon } from '#web-shared/icons.tsx'
import { ComposerField } from '#web-titan/composer-field.tsx'
import { useChatDrafts } from '#web-titan/chat-drafts.ts'
import { hasPendingImage } from '#web-titan/draft.ts'
import { useCardAgent, RepositoryPicker, type RepositoryOption } from '#web-workers/card-agent.tsx'
import { CommandFailure } from '#web-shared/pending-intents.ts'
import type { Command } from '#web-app/connection.ts'
import { DESCRIPTION_LIMIT_MESSAGE, descriptionExceedsLimit, taskDescription } from './description.ts'
import { StartComposer, StartControl } from './start-control.tsx'
import { useClickAway } from './click-away.ts'
import { createTrace } from '#web-app/create-trace.ts'

const OWNER_SAVED = 'saved by the owner'
const DERIVED_TITLE_LENGTH = 80

export interface TaskDraft {
  title: string
  description: string
  prompt: string
  attempt: string
  project?: string
}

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
)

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
  recover,
  draft,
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
  submitted(): void
  recover({ draft }: { draft: TaskDraft }): void
  draft?: TaskDraft
  close(): void
  notify({ text }: { text: string }): void
}) {
  const formId = `${group}:${parent ?? ''}`
  const viewKey = ({ field }: { field: string }) => sessionViewKey({
    scope: 'create',
    id: formId,
    field,
  })
  const [
    title,
    setTitle,
  ] = useSessionView({
    key: viewKey({ field: 'title' }),
    initial: draft?.title ?? '',
  })
  const [
    description,
    setDescription,
  ] = useSessionView({
    key: viewKey({ field: 'description' }),
    initial: draft?.description ?? '',
  })
  const [
    prompting,
    setPrompting,
  ] = useSessionView({
    key: viewKey({ field: 'prompting' }),
    initial: !!draft?.prompt,
  })
  const [
    chosenProject,
    chooseProject,
  ] = useSessionView({
    key: sessionViewKey({
      scope: 'create-project',
      id: group,
      field: 'project',
    }),
    initial: draft?.project ?? '',
  })
  const grouped = repositories.length > 1
  const repository = grouped && repositories.some(option => option.value === chosenProject)
    ? chosenProject : repositories[0]?.value
  const cardProject = grouped ? repository : project
  const [attempt] = useSessionView({
    key: viewKey({ field: 'attempt' }),
    initial: draft?.attempt ?? crypto.randomUUID(),
  })
  const area = useRef<HTMLElement>(null)
  const titleField = useRef<HTMLTextAreaElement>(null)
  useTaskEditorFocus({
    titanId,
    id: `new:${attempt}`,
    kind: 'edit',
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
    text: draft?.prompt ?? '',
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
  const unavailable = !connected || imagesLoading || descriptionTooLong
  createTrace({
    entry: {
      stage: 'render',
      title,
      connected,
      attempt,
    },
  })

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
  }: {
    start?: boolean
    text?: string
  } = {}) => {
    const savedDescription = taskDescription({ text: description })
    const name = cardTitle({
      title,
      text: savedDescription || text || prompt,
    })

    createTrace({
      entry: {
        stage: 'submit',
        unavailable,
        connected,
        name,
        attempt,
      },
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

    const saving = command({
      name: 'task',
      args,
    })
    createTrace({ entry: { stage: 'sent' } })
    const submittedDraft = drafts.read()
    forgetForm()
    submitted()
    createTrace({ entry: { stage: 'submitted' } })

    try {
      await saving

      if (text && drafts.read().id === submittedDraft.id) {
        drafts.setDraft({ text: '' })
        drafts.flush()
      }
    } catch (error) {
      createTrace({
        entry: {
          stage: 'error',
          message: String(error),
        },
      })

      if (!(error instanceof CommandFailure) || error.outcome === 'refused') {
        recover({
          draft: {
            title,
            description,
            prompt: text || prompt,
            attempt,
            project: cardProject,
          },
        })
      }

      notify({ text: error instanceof Error ? error.message : String(error) })
    }
  }

  const leave = () => {
    if (written) {
      void submit()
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
          disabled={!connected}
        />
      )}
      <span className="eyebrow">Description</span>
      <ComposerField
        label="Description"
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
            agent={agent}
            disabled={unavailable || !written}
            start={() => void submit({ start: true })}
            prompt={() => setPrompting(true)}
          />
        </div>
      )}
    </section>
  )
}
