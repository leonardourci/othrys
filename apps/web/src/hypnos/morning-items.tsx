import { statusColor } from '#web-tasks/status-color.ts'
import { Button } from '#web-shared/ui/controls.tsx'
import { RichText } from '#web-shared/ui/rich-text.tsx'
import { Disclosure } from '#web-shared/ui/disclosure.tsx'
import { clock } from '#web-shared/time.ts'
import { attentionText, type MorningDecision, type MorningTask } from './morning-data.ts'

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
  const stamp = clock({
    at: decision.at,
    timeZone,
  })

  return (
    <article className="flex min-w-0 flex-col gap-3 border-b border-line py-4">
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <RichText text={decision.link} openTask={openTask} />
          <p className="mt-1 text-meta text-muted">Decision · {stamp}</p>
        </div>
        <Button disabled={!commentAvailable} onClick={comment}>Comment</Button>
      </div>
      <RichText text={decision.summary || 'Decision summary missing.'} />
      {decision.why && <section><h3 className="mb-1 text-ui font-medium">Why</h3><RichText text={decision.why} /></section>}
      {decision.effect && <section><h3 className="mb-1 text-ui font-medium">For you</h3><RichText text={decision.effect} /></section>}
      {decision.alternatives && <Disclosure title="Other options"><RichText text={decision.alternatives} /></Disclosure>}
      {decision.instructions && <Disclosure title="Instructions in use"><RichText text={decision.instructions.rules} />{decision.instructions.note && <RichText text={decision.instructions.note} />}</Disclosure>}
      {decision.gaps.length > 0 && <p className="text-meta text-muted">Not recorded: {decision.gaps.join(', ')}</p>}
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

  const text = status.reason ? `${status.text} · ${status.reason}` : status.text

  return {
    text,
    color: statusColor({ status }),
  }
}

export function MorningTaskItem({
  row,
  comment,
  openTask,
}: {
  row: MorningTask
  openTask({ id }: { id: string }): void
  comment(): void
}) {
  const state = stateFor({ row })
  const attention = attentionText({ value: row.attention })

  return (
    <article className="flex min-w-0 flex-col gap-3 border-b border-line py-4">
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1"><RichText text={row.link} openTask={openTask} /><p className={`mt-1 text-meta ${state.color}`}>{state.text}</p></div>
        <Button disabled={!row.ownerTitanId} onClick={comment}>Comment</Button>
      </div>
      {row.summary ? <RichText text={row.summary} /> : <p className="text-ui text-muted">No wrap-up recorded.</p>}
      {attention && <RichText text={attention} />}
      {row.result?.proof && <RichText text={row.result.proof} />}
      {row.links.map((
        link,
        index,
      ) => <RichText key={index} text={link.url} />)}
    </article>
  )
}
