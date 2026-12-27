import { useState } from 'react'
import { Tooltip } from '#web-shared/ui/tooltip.tsx'
import { MessageFooter } from './message-surface.tsx'
import { CopyButton } from '#web-shared/ui/copy-button.tsx'
import { TaskReference } from '#web-tasks/task-reference.tsx'
import { clock } from '#web-shared/time.ts'
import { copiedText,duration } from './chat.ts'
import { leadingTask, type TurnTiming } from '#chat/chat-messages.ts'
import type { ThreadEntry } from '#chat/transcripts-read.ts'
import type { TurnActions } from '#chat/conversation.ts'

import { Disclosure } from '#web-shared/ui/disclosure.tsx'
import { RichText } from '#web-shared/ui/rich-text.tsx'
import { UpdateEntry } from '#web-tasks/update-rows.tsx'
import type { OthrysLookup } from './othrys-action.ts'
import { KEPT_ROWS } from './old-messages.ts'
import { progressRows } from './progress-rows.ts'
import { ProgressTrace } from './trace-row.tsx'

const OPENED_PROGRESS = new Set<string>()

const rememberOpen = ({
  notes,
  open,
}: {
  notes: ThreadEntry[]
  open: boolean
}) => {
  for (const { id } of notes) {
    if (open) {
      OPENED_PROGRESS.add(id)
    } else {
      OPENED_PROGRESS.delete(id)
    }
  }
}

export function TurnActionsFold({
  fold,
  agent,
  lookup,
  toolDetails = false,
  thinkingDetails = false,
}: {
  fold: TurnActions
  agent: string
  lookup: OthrysLookup
  toolDetails?: boolean
  thinkingDetails?: boolean
}) {
  const rows = progressRows({ notes: fold.notes })
  const [
    open,
    setOpen,
  ] = useState(() => fold.notes.some(({ id }) => OPENED_PROGRESS.has(id)))
  const stepsOnPage = open || rows.length <= KEPT_ROWS

  if (!rows.length && !fold.tasks.length) {
    return null
  }

  const changes = fold.tasks.reduce(
    (
      count,
      task,
    ) => count + task.updates.length,
    0,
  )
  let label = <>{agent}’s progress · {rows.length} {rows.length === 1 ? 'update' : 'updates'}</>

  if (fold.tasks.length) {
    const tasks = fold.tasks.length === 1
      ? <>{fold.tasks[0]!.title}</>
      : <>{fold.tasks.length} tasks</>
    label = <>Titan acted on {tasks} · {changes} {changes === 1 ? 'change' : 'changes'}</>
  }

  return (
    <div className="turn-actions mx-0 mt-0.5 mb-3 text-meta text-muted [&>.disclosure:focus-within>summary>.disclosure-chevron]:opacity-100 [&>.disclosure>.disclosure-body]:px-0 [&>.disclosure>.disclosure-body]:pt-2.5 [&>.disclosure>.disclosure-body]:pb-0 [&>.disclosure>summary]:justify-start [&>.disclosure>summary]:gap-1.25 [&>.disclosure>summary]:p-0 [&>.disclosure>summary]:text-inherit-size [&>.disclosure>summary>.disclosure-chevron]:ml-0 [&>.disclosure>summary>.disclosure-chevron]:transition-opacity [&>.disclosure>summary>.disclosure-chevron]:duration-base [&>.disclosure>summary>.disclosure-chevron]:ease-ui [&>.disclosure[open]>summary>.disclosure-chevron]:opacity-100 [@media(hover:hover)]:[&>.disclosure:hover>summary>.disclosure-chevron]:opacity-100 [@media(hover:hover)]:[&>.disclosure>summary>.disclosure-chevron]:opacity-0">
      <Disclosure
        title={label}
        open={open}
        onToggle={({ open: opened }) => {
          setOpen(opened)
          rememberOpen({
            notes: fold.notes,
            open: opened,
          })
        }}
      >
        {rows.length > 0 && stepsOnPage && (
          <section className="turn-progress mb-3">
            <span className="eyebrow">Progress</span>
            {rows.map(row => (
              <div key={row.entry.id} data-progress-id={row.entry.reference ?? row.entry.id}>
                {row.kind === 'message'
                  ? <div className="mt-1.5 text-chat leading-(--chat-line)"><RichText text={row.entry.text} /></div>
                  : (
                    <ProgressTrace
                      row={row}
                      open={row.kind === 'tool' ? toolDetails : thinkingDetails}
                      lookup={lookup}
                    />
                  )}
              </div>
            ))}
          </section>
        )}
        {fold.tasks.map(task => (
          <section key={task.task} className="turn-task [&+.turn-task]:mt-3 [&+.turn-task]:border-t [&+.turn-task]:border-line [&+.turn-task]:pt-3">
            <TaskReference id={task.task} />
            <div className="turn-task-updates mt-2 [&_.update-main]:text-ink [&_.update-title]:font-normal">
              {task.updates.map(update => <UpdateEntry key={update.id} update={update} />)}
            </div>
          </section>
        ))}

      </Disclosure>
    </div>
  )
}

export function TurnFooter({
  entry,
  turn,
  taskTitle,
}: {
  entry: ThreadEntry
  turn?: TurnTiming
  taskTitle?: string
}) {
  const at = entry.at ?? turn?.end
  let description: string | undefined

  if (turn) {
    const took = duration({ ms: Date.parse(turn.end) - Date.parse(turn.start) })
    const started = clock({
      at: turn.start,
      seconds: true,
    })
    const stopped = clock({
      at: turn.end,
      seconds: true,
    })
    description = `Worked for ${took} · started ${started} · stopped ${stopped}`
  } else if (at) {
    description = `Sent ${new Date(at).toLocaleDateString()}, ${clock({
      at,
      seconds: true,
    })}`
  }

  return (
    <MessageFooter variant="agent">
      <CopyButton
        label="Copy reply"
        text={() => copiedText({
          text: entry.text,
          task: leadingTask({ entry }) ?? turn?.task,
          title: taskTitle,
        })}
      />
      {at && (
        <Tooltip asChild content={description}>
          <time dateTime={at}>{clock({ at })}</time>
        </Tooltip>
      )}
    </MessageFooter>
  )
}
