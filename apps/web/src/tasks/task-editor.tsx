import { useSessionView } from '#web-app/session-view.ts'
import { taskViewKey, useTaskEditorFocus } from './task-view.ts'
import { useRef } from 'react'
import type { Card } from '#tasks/model.ts'
import { Input } from '#web-shared/ui/controls.tsx'
import { useClickAway } from './click-away.ts'
import { ComposerField, type ComposerFieldHandle } from '#web-chat/composer-field.tsx'
import { hasPendingImage } from '#web-chat/draft.ts'
import { DESCRIPTION_LIMIT_MESSAGE, descriptionExceedsLimit, taskDescription } from './description.ts'
import type { Command } from '#web-connection/connection.ts'

// What the owner typed; null leaves a field on the card's own text.
export interface TaskDraft {
  title: string | null
  brief: string | null
}

const typedOver = ({
  saved,
  text,
}: {
  saved: string
  text: string
}) => text === saved ? null : text

export function TaskEditor({
  titanId,
  card,
  version,
  draft,
  command,
  close,
  failed,
  notify,
}: {
  titanId: string
  card: Card
  version: number
  draft?: TaskDraft
  command: Command
  close(): void
  notify({ text }: { text: string }): void
  failed({
    draft,
    error,
  }: {
    draft: TaskDraft
    error: Error
  }): void
}) {
  const [
    typedTitle,
    setTypedTitle,
  ] = useSessionView({
    key: taskViewKey({
      titanId,
      id: card.id,
      field: 'editor.title',
    }),
    initial: draft?.title ?? null,
  })
  const [
    typedBrief,
    setTypedBrief,
  ] = useSessionView({
    key: taskViewKey({
      titanId,
      id: card.id,
      field: 'editor.brief',
    }),
    initial: draft?.brief ?? null,
  })
  const savedBrief = card.brief ?? ''
  const title = typedTitle ?? card.title
  const brief = typedBrief ?? savedBrief
  const titleField = useRef<HTMLTextAreaElement>(null)
  const briefField = useRef<ComposerFieldHandle>(null)
  const form = useRef<HTMLFormElement>(null)
  useTaskEditorFocus({
    titanId,
    id: card.id,
    kind: 'edit',
    version,
    field: titleField,
  })

  const imagesLoading = hasPendingImage({ text: brief })
  const nextBrief = taskDescription({ text: brief })
  const tooLong = descriptionExceedsLimit({ text: brief })
  const blocked = imagesLoading || tooLong
  const blockedReason = imagesLoading ? 'Images are still loading' : DESCRIPTION_LIMIT_MESSAGE

  const save = () => {
    const nextTitle = title.replace(
      /\s+/g,
      ' ',
    ).trim()

    if (blocked) {
      return
    }

    const saving = [
      ...(nextTitle && nextTitle !== card.title ? [
        command({
          name: 'task',
          args: [
            'rename',
            card.id,
            '--title',
            nextTitle,
            '--event-id',
            crypto.randomUUID(),
          ],
        }),
      ] : []),
      ...(nextBrief !== savedBrief ? [
        command({
          name: 'task',
          args: [
            'brief',
            card.id,
            `--brief=${nextBrief}`,
            '--event-id',
            crypto.randomUUID(),
          ],
        }),
      ] : []),
    ]
    close()
    void Promise.all(saving).catch((error: unknown) => failed({
      draft: {
        title: typedTitle,
        brief: typedBrief,
      },
      error: error instanceof Error ? error : new Error(String(error)),
    }))
  }

  const leave = () => blocked ? notify({ text: blockedReason }) : save()

  useClickAway({
    area: form,
    away: leave,
  })

  return (
    <form
      ref={form}
      noValidate
      className="task-editor flex flex-col gap-1.5 [&>.row]:flex-wrap"
      aria-label="Edit title and description"
      onSubmit={event => {
        event.preventDefault(); save()
      }}
      onKeyDown={event => {
        if (event.nativeEvent.isComposing) {
          return
        }

        if (event.key === 'Escape') {
          event.preventDefault(); event.stopPropagation(); close()
        } else if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
          event.preventDefault(); event.stopPropagation(); save()
        }
      }}
    >
      <Input
        ref={titleField}
        aria-label="Task title"
        value={title}
        onChange={event => setTypedTitle(typedOver({
          saved: card.title,
          text: event.target.value,
        }))}
        onKeyDown={event => {
          if (event.key === 'Enter' && !event.nativeEvent.isComposing && !event.metaKey && !event.ctrlKey) {
            event.preventDefault(); briefField.current?.input?.focus()
          }
        }}
      />
      <span className="eyebrow">Description</span>
      <ComposerField
        ref={briefField}
        label="Description"
        placeholder="Describe the task…"
        value={brief}
        change={({ text }) => setTypedBrief(typedOver({
          saved: savedBrief,
          text,
        }))}
      />
      {blocked && <p className="muted small">{blockedReason}</p>}
    </form>
  )
}
