import { useEffect, useState } from 'react'
import type { RanRow } from '#machines/model.ts'
import type { CommandSpan } from '#tasks/times.ts'
import type { Command } from '#web-app/connection.ts'
import { failureText } from '#web-models/account-row.tsx'
import { Button } from '#web-shared/ui/controls.tsx'
import { momentText, spanText, tookText, type RangeId, type Span } from './ranges.ts'

const SHARE_AROUND_CLICK = 0.005

type Opens = NonNullable<RanRow['opens']>

export interface RowActions {
  open({ opens }: { opens: Opens }): void
  commandFor({ id }: { id: string }): Command
}

const distance = ({
  bar,
  at,
}: {
  bar: Span
  at: number
}) => Math.max(
  bar.from - at,
  at - bar.to,
  0,
)

const nearestBar = ({
  spans,
  at,
}: {
  spans: Span[]
  at: number
}) => spans.reduce((
  nearest,
  bar,
) => distance({
  bar,
  at,
}) < distance({
  bar: nearest,
  at,
}) ? bar : nearest)

const timeText = ({ at }: { at: number }) => new Date(at).toISOString()

interface Answer {
  asked: string
  commands: CommandSpan[]
  error?: string
}

function useCommands({
  commandFor,
  opens: {
    titan,
    task,
  },
  from,
  to,
}: {
  commandFor: RowActions['commandFor']
  opens: Opens
  from: string
  to: string
}): Answer | undefined {
  const [
    answer,
    setAnswer,
  ] = useState<Answer>()
  const asked = `${task} ${from} ${to}`

  useEffect(
    () => {
      if (task === undefined) {
        return
      }

      let wanted = true

      const show = ({
        commands = [],
        error,
      }: Partial<Answer>) => {
        if (wanted) {
          setAnswer({
            asked,
            commands,
            error,
          })
        }
      }

      commandFor({ id: titan })({
        name: 'task',
        args: [
          'times',
          task,
          '--from',
          from,
          '--to',
          to,
        ],
      }).then(
        ({ commands }) => show({ commands: commands as CommandSpan[] }),
        (failure: unknown) => show({ error: failureText({ error: failure }) }),
      )

      return () => {
        wanted = false
      }
    },
    [
      asked,
      commandFor,
      from,
      task,
      titan,
      to,
    ],
  )

  return answer?.asked === asked ? answer : undefined
}

function Commands({
  answer,
  range,
  stillGoing,
}: {
  answer?: Answer
  range: RangeId
  stillGoing: boolean
}) {
  if (!answer) {
    return <p className="text-muted" role="status">Looking for its commands…</p>
  }

  if (answer.error) {
    return <p className="text-red" role="alert">{answer.error}</p>
  }

  if (!answer.commands.length) {
    return (
      <p className="text-muted">
        {stillGoing ? 'The commands of a turn show here once it ends.' : 'No command of 10 seconds or more ran then.'}
      </p>
    )
  }

  return (
    <ul className="grid gap-1" aria-label="Commands of 10 seconds or more">
      {answer.commands.map(({
        from,
        ms,
        what,
      }) => (
        <li key={`${from} ${what}`} className="grid grid-cols-machine-command gap-x-2 max-phone:grid-cols-1">
          <span className="text-muted tabular-nums">
            {momentText({
              at: Date.parse(from),
              range,
            })} · {tookText({ ms })}
          </span>
          <code className="line-clamp-3 font-mono text-meta wrap-anywhere">{what}</code>
        </li>
      ))}
    </ul>
  )
}

export function RowDetails({
  title,
  opens,
  spans,
  span,
  at,
  range,
  actions,
}: {
  title: string
  opens: Opens
  spans: Span[]
  span: Span
  at: number
  range: RangeId
  actions: RowActions
}) {
  const bar = nearestBar({
    spans,
    at,
  })
  const around = (span.to - span.from) * SHARE_AROUND_CLICK
  const answer = useCommands({
    commandFor: actions.commandFor,
    opens,
    from: timeText({
      at: Math.max(
        Math.min(
          at,
          bar.to,
        ) - around,
        bar.from,
      ),
    }),
    to: timeText({
      at: Math.min(
        Math.max(
          at,
          bar.from,
        ) + around,
        bar.to,
      ),
    }),
  })
  const time = spanText({
    span: bar,
    range,
  })

  return (
    <div className="row-details mb-2 flex flex-wrap items-start justify-between gap-x-3.5 gap-y-2 rounded-card border border-line bg-raised px-3 py-2.5 text-meta">
      <div className="grid min-w-0 flex-1 gap-1.5">
        <p><b className="text-ui">{time}</b> · {tookText({ ms: bar.to - bar.from })}
        </p>
        {opens.task !== undefined && (
          <Commands
            answer={answer}
            range={range}
            stillGoing={bar.to === span.to}
          />
        )}
      </div>
      <Button variant="surface" onClick={() => actions.open({ opens })}>{opens.task === undefined ? `Open ${title}` : 'Open task'}</Button>
    </div>
  )
}
