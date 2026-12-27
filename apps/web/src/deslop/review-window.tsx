import type { ReactNode } from 'react'
import type { EarlierReview, PageReview, ReviewDetails } from '#deslop/model.ts'
import type { Command } from '#web-connection/connection.ts'
import { useCachedList } from '#web-shared/cached-list.ts'
import { ICON_SIZE, Icon } from '#web-shared/icons.tsx'
import { Chip } from '#web-shared/ui/chip.tsx'
import { Dialog } from '#web-shared/ui/dialog.tsx'
import { ErrorBanner } from '#web-shared/ui/status-message.tsx'
import { relativeTime } from '#web-tasks/brief.ts'
import { CardSection } from '#web-tasks/card-shell.tsx'
import { ReviewMark } from './review-mark.tsx'
import { versionText } from './review-words.ts'

const CHECK_LOOKS = {
  passed: {
    icon: 'check',
    tone: 'text-green',
  },
  failed: {
    icon: 'error',
    tone: 'text-coral',
  },
  pending: {
    icon: 'waiting',
    tone: 'text-slate',
  },
}

const EARLIER_LOOKS = {
  ...CHECK_LOOKS,
  stopped: {
    icon: 'stop_outline',
    tone: 'text-muted',
  },
}

const EARLIER_TEXT = {
  passed: 'Reviewed',
  failed: 'Failed on',
  pending: 'Read, checks not done:',
  stopped: 'Stopped on',
}

const QUOTED = 'm-0 max-h-60 overflow-auto rounded-lg border border-line bg-raised px-3 py-2 font-mono text-code whitespace-pre-wrap'

function Line({
  look,
  children,
}: {
  look: {
    icon: string
    tone: string
  }
  children: ReactNode
}) {
  return (
    <li className="flex min-w-0 items-center gap-2 py-0.75">
      <span className={`shrink-0 ${look.tone}`}><Icon name={look.icon} size={ICON_SIZE.inline} /></span>
      {children}
    </li>
  )
}

function Question({ question }: { question: ReviewDetails['questions'][number] }) {
  const { answer } = question

  return (
    <li className="flex flex-col gap-1 rounded-lg border border-line px-3 py-2.5">
      <span className="flex flex-wrap items-center gap-2">
        <Chip>{question.tag}</Chip>
        <code className="min-w-0 font-mono text-code wrap-anywhere text-muted">{question.file}</code>
      </span>
      <p className="m-0 wrap-anywhere whitespace-pre-line">{question.question}</p>
      {question.recommendation && <p className="m-0 text-muted">deslop would: {question.recommendation}</p>}
      <span className={`flex items-start gap-1.5 ${answer ? 'text-green' : 'text-slate'}`}>
        <span className="mt-0.75 shrink-0"><Icon name={answer ? 'check' : 'waiting'} size={ICON_SIZE.inline} /></span>
        {answer ? `Answered: ${answer}` : 'The worker has it'}
      </span>
    </li>
  )
}

function Earlier({
  review,
  now,
}: {
  review: EarlierReview
  now: number
}) {
  return (
    <Line look={EARLIER_LOOKS[review.state]}>
      <span className="min-w-0 truncate">{EARLIER_TEXT[review.state]} {review.head ?? 'an unknown version'}</span>
      <span className="ml-auto shrink-0 text-meta text-muted">
        {relativeTime({
          at: review.at,
          now,
          compact: true,
        })}
      </span>
    </Line>
  )
}

function Details({
  details,
  now,
}: {
  details: ReviewDetails
  now: number
}) {
  const failed = details.checks.find(({ state }) => state === 'failed')

  return (
    <>
      {details.questions.length > 0 && (
        <CardSection heading="Questions for the worker">
          <ul className="m-0 flex list-none flex-col gap-2 p-0">
            {details.questions.map(question => (
              <Question key={`${question.file}\n${question.question}`} question={question} />
            ))}
          </ul>
        </CardSection>
      )}
      {failed?.failure && (
        <CardSection heading="What failed">
          <pre className={QUOTED}>{failed.failure}</pre>
        </CardSection>
      )}
      {details.findings.length > 0 && (
        <CardSection heading="What it found">
          <ul className="m-0 list-disc pl-4.5">
            {details.findings.map(finding => (
              <li key={finding} className="py-0.5 wrap-anywhere whitespace-pre-line">{finding}</li>
            ))}
          </ul>
        </CardSection>
      )}
      {details.checks.length > 0 && (
        <CardSection heading="Checks">
          <ul className="m-0 list-none p-0">
            {details.checks.map(check => (
              <Line key={check.name} look={CHECK_LOOKS[check.state]}>{check.name}</Line>
            ))}
          </ul>
        </CardSection>
      )}
      {details.earlier.length > 0 && (
        <CardSection heading="Earlier reviews">
          <ul className="m-0 list-none p-0">
            {details.earlier.map(review => (
              <Earlier key={review.run} review={review} now={now} />
            ))}
          </ul>
        </CardSection>
      )}
    </>
  )
}

export function ReviewWindow({
  task,
  run,
  review,
  command,
  connected,
  now,
  close,
}: {
  task: string
  run: string
  review: PageReview
  command: Command
  connected: boolean
  now: number
  close(): void
}) {
  const {
    value,
    error,
  } = useCachedList<ReviewDetails>({
    key: `review:${run}:${review.state}:${review.at}`,
    connected,
    open: true,
    fetch: async () => (await command({
      name: 'review',
      args: [
        task,
        run,
      ],
    })).review as ReviewDetails,
  })

  return (
    <Dialog
      title={<span className="flex items-center gap-2"><Icon name="lint" size={ICON_SIZE.control} /><span className="min-w-0 wrap-anywhere">{`Review of ${review.name}`}</span></span>}
      className="h-dialog-height w-dialog-wide"
      close={close}
    >
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-4 py-3.5 text-ui">
        <p className="m-0 flex items-center gap-2"><ReviewMark review={review} />{versionText({ review })}</p>
        {error && <ErrorBanner role="alert">{error}</ErrorBanner>}
        {value && <Details details={value} now={now} />}
      </div>
    </Dialog>
  )
}
