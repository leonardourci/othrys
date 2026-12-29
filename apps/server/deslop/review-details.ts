import { dirname } from 'node:path'
import { TitanError } from '#store/errors.ts'
import type { ReviewDetails } from './model.ts'
import { observedReviews } from './observed.ts'
import { readQuestionsOfRunAndOpenOnes } from './open-questions.ts'
import { finishedRecords, readReviewRecord } from './review-record.ts'
import { shortCommit } from './review.ts'

const MOST_EARLIER = 5
const ASKED = /^(?:[-*]\s+)?Question \[/
const CLOSING = /^Review complete:/

function findingsWithoutQuestionsOf({ text }: { text: string }): string[] {
  const findings: string[] = []

  for (const line of text.split('\n')) {
    if (/^\s+\S/.test(line) && findings.length) {
      findings[findings.length - 1] += `\n${line.trim()}`
    } else if (line.trim()) {
      findings.push(line.trim())
    }
  }

  return findings.filter(finding => !ASKED.test(finding) && !CLOSING.test(finding))
}

export async function reviewDetails({
  task,
  run,
}: {
  task: string
  run: string
}): Promise<ReviewDetails> {
  const review = observedReviews({ task }).find(known => known.run === run)

  if (!review) {
    throw new TitanError({
      message: 'this review is no longer on the task',
      code: 'NOT_FOUND',
    })
  }

  const record = readReviewRecord({ path: review.record })
  const finished = await finishedRecords({ folder: dirname(review.record) })

  return {
    questions: review.questions ? readQuestionsOfRunAndOpenOnes({
      file: review.questions.file,
      run,
    }) : [],
    findings: findingsWithoutQuestionsOf({ text: record.findings }),
    checks: record.checks,
    earlier: finished
      .filter(({
        id,
        startedAt,
      }) => id !== run && startedAt < review.startedAt)
      .slice(
        0,
        MOST_EARLIER,
      )
      .map(({
        id,
        ending,
        head,
        endedAt,
      }) => ({
        run: id,
        state: ending,
        head: head && shortCommit({ commit: head }),
        at: endedAt,
      })),
  }
}
