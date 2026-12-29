import type { HypnosFact, HypnosSummaryReceipt } from '#hypnos/page.ts'
import type { HypnosReport } from '#hypnos/records.ts'
import { TITAN_CARD } from '#titan/identity.ts'
import { TaskReference } from '#web-tasks/task-reference.tsx'
import { RichText } from '#web-shared/ui/rich-text.tsx'
import { clock } from '#web-shared/time.ts'

function Report({ report }: { report: HypnosReport }) {
  const details = Object.entries({
    Why: report.why,
    Effect: report.effect,
    Basis: report.basis,
    Alternatives: report.alternatives,
    Proof: report.proof,
  }).flatMap(([
    label,
    text,
  ]) => text ? [
    {
      label,
      text,
    },
  ] : [])
  const title = report.kind === 'decision' ? 'Decision details' : 'Result details'

  return (
    <>
      <RichText text={report.summary} />
      {!!details.length && (
        <details className="text-ui"><summary className="cursor-pointer text-muted">{title}</summary>
          {details.map(({
            label,
            text,
          }) => (
            <div key={label} className="mt-1">
              <span className="text-meta font-medium text-muted">{label}</span>
              <RichText text={text} />
            </div>
          ))}
        </details>
      )}
      {!!report.gaps.length && <p className="text-meta text-muted">Missing {report.gaps.join(', ')}</p>}
    </>
  )
}

function RecordLine({ item }: { item: HypnosFact | HypnosReport }) {
  const task = item.taskId !== TITAN_CARD
  const end = 'to' in item && item.to ? clock({ at: item.to }) : undefined
  const label = 'title' in item ? item.title : item.taskId
  const text = 'text' in item ? [
    item.text,
    item.url,
  ].filter(Boolean).join('\n\n') : ''

  return (
    <li className="flex min-w-0 flex-col gap-1 border-t border-line py-3">
      <div className="flex flex-wrap items-center gap-x-2 text-meta text-muted">
        <time dateTime={item.at}>{clock({ at: item.at })}</time>
        {end && <span>to {end}</span>}
        <span className="capitalize">{item.kind}</span>
        {'actor' in item && <span>{item.actor}</span>}
        {'state' in item && item.state && <span>{item.state}</span>}
        {task && <TaskReference id={item.taskId}>{label}</TaskReference>}
      </div>
      {'summary' in item ? <Report report={item} /> : <RichText text={text} />}
    </li>
  )
}

const recordKey = ({ item }: { item: HypnosFact | HypnosReport }) => 'id' in item ? item.id : JSON.stringify([
  item.at,
  item.taskId,
  item.kind,
  item.text,
  item.url,
])

export function SummaryFacts({ receipt }: { receipt: HypnosSummaryReceipt }) {
  const items = [
    ...receipt.facts,
    ...receipt.reports,
  ].sort((
    a,
    b,
  ) => b.at.localeCompare(a.at))

  return (
    <section aria-label="Activity" className="mt-6 text-ui">
      <h2 className="mb-2 text-pane font-medium">Activity</h2>
      {!items.length && <p className="text-muted">No activity recorded for this period.</p>}
      <ol>
        {items.map(item => <RecordLine key={recordKey({ item })} item={item} />)}
      </ol>
    </section>
  )
}
