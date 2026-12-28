import { TITAN_CARD } from '#titan/identity.ts'
import { statusColor } from '#web-tasks/status-color.ts'
import { Button } from '#web-shared/ui/controls.tsx'
import { IconButton } from '#web-shared/ui/icon-button.tsx'
import { RichText } from '#web-shared/ui/rich-text.tsx'
import { Disclosure } from '#web-shared/ui/disclosure.tsx'
import { TitanLabel } from '#web-titan/titan-title.tsx'
import { markdownText } from '#web-chat/markdown-text.ts'
import { clock } from '#web-shared/time.ts'
import { attentionText, type MorningDecision, type MorningTask } from './morning-data.ts'

export function MorningTaskSource({
  row,
  at,
  timeZone,
  openTask,
}: {
  row: Pick<MorningTask, 'taskId' | 'titanId' | 'title' | 'titanName' | 'titanIcon'>
  at?: string
  timeZone?: string
  openTask({ id }: { id: string }): void
}) {
  const title = row.taskId === TITAN_CARD ? (
    <TitanLabel name={row.titanName} icon={row.titanIcon} />
  ) : markdownText({ text: row.title })

  return (
    <div className="flex min-w-0 flex-wrap items-center gap-1 text-meta text-muted">
      {at && (
        <span>{clock({
          at,
          timeZone,
        })} ·
        </span>
      )}
      <Button className="min-h-6 min-w-0 justify-start gap-1 p-0 text-left text-meta text-muted" onClick={() => openTask({ id: row.taskId })}>
        {title}
      </Button>
    </div>
  )
}

function Headline({ text }: { text: string }) {
  return (
    <div className="[&_.markdown]:text-workspace [&_.markdown]:font-medium" role="heading" aria-level={3}>
      <RichText text={text} />
    </div>
  )
}

export function MorningDecisionItem({
  decision,
  comment,
  timeZone,
  openTask,
  commentAvailable,
}: {
  decision: MorningDecision
  timeZone?: string
  openTask({ id }: { id: string }): void
  commentAvailable: boolean
  comment(): void
}) {
  return (
    <article className="flex min-w-0 flex-col gap-3 border-b border-line py-5">
      <div className="flex items-start justify-between gap-3">
        <MorningTaskSource
          row={decision.subject}
          at={decision.at}
          timeZone={timeZone}
          openTask={openTask}
        />
        <IconButton
          icon="comment"
          label="Comment"
          disabled={!commentAvailable}
          onClick={comment}
        />
      </div>
      <Headline text={decision.summary || 'Decision summary missing.'} />
      {decision.why && <RichText text={decision.why} />}
      {decision.effect && <section><h4 className="mb-1 text-meta text-muted">For you</h4><RichText text={decision.effect} /></section>}
      {decision.alternatives && <section className="rounded-lg border border-line bg-raised p-3"><h4 className="mb-2 text-meta text-muted">Other options</h4><RichText text={decision.alternatives} /></section>}
      {decision.gaps.length > 0 && <p className="text-meta text-muted">Not recorded: {decision.gaps.join(', ')}</p>}
      {decision.instructions && <Disclosure title="Rule" className="text-muted"><RichText text={decision.instructions.rules} />{decision.instructions.note && <RichText text={decision.instructions.note} />}</Disclosure>}
    </article>
  )
}

function stateFor({ row }: { row: MorningTask }) {
  let status = row.status ?? {
    kind: 'open',
    text: 'Open',
  }

  if (row.attention) {
    status = {
      kind: 'needs-you',
      text: 'Needs you',
    }
  } else if (row.done) {
    status = {
      kind: 'done',
      text: 'Done',
    }
  }

  return {
    text: status.reason ? `${status.text} · ${status.reason}` : status.text,
    color: statusColor({ status }),
  }
}

export function MorningTaskItem({
  row,
  comment,
  timeZone,
  openTask,
}: {
  row: MorningTask
  timeZone?: string
  openTask({ id }: { id: string }): void
  comment(): void
}) {
  const state = stateFor({ row })
  const attention = attentionText({ value: row.attention })
  const headline = attention || row.summary || 'No wrap-up recorded.'

  return (
    <article className="flex min-w-0 flex-col gap-3 border-b border-line py-5">
      <div className="flex items-center justify-between gap-3"><p className={`text-meta ${state.color}`}>{state.text}</p><IconButton
        icon="comment"
        label="Comment"
        disabled={!row.ownerTitanId}
        onClick={comment}
      />
      </div>
      <Headline text={headline} />
      {attention && row.summary && row.summary !== attention && <RichText text={row.summary} />}
      {row.result?.proof && <RichText text={row.result.proof} />}
      {row.links.map((
        link,
        index,
      ) => <RichText key={index} text={link.url} />)}
      <MorningTaskSource
        row={row}
        at={row.result?.at}
        timeZone={timeZone}
        openTask={openTask}
      />
    </article>
  )
}
