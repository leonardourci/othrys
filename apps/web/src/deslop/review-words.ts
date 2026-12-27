import type { PageReview } from '#deslop/model.ts'

const PHASES: Record<string, string> = {
  starting: 'at the start',
  review: 'reading the change',
  clean: 'reading the files',
  checks: 'at the checks',
  ci: 'at GitHub’s checks',
  try: 'trying the change',
  proof: 'at the end',
  answer: 'applying answers',
}

function phaseText({ step }: { step?: string }): string {
  if (step?.startsWith('check-fix')) {
    return 'fixing a check'
  }

  return step ? PHASES[step] ?? step : ''
}

function questionsText({ open }: { open: number }): string {
  return open === 1 ? '1 question' : `${open} questions`
}

function blockersText({ blockers }: { blockers: number }): string {
  if (!blockers) {
    return ''
  }

  return blockers === 1 ? '1 blocker' : `${blockers} blockers`
}

interface ReviewLook {
  icon?: string
  tone: string
  text: string
  detail: string
}

// How a review reads in one line: its icon and color, what happened, and the one fact beside it.
export function reviewLook({ review }: { review: PageReview }): ReviewLook {
  switch (review.state) {
    case 'running':
      return {
        tone: 'text-green',
        text: 'Reviewing',
        detail: phaseText({ step: review.step }),
      }
    case 'passed':
      return review.questions ? {
        icon: 'decision',
        tone: 'text-slate',
        text: questionsText(review.questions),
        detail: blockersText(review.questions),
      } : {
        icon: 'check',
        tone: 'text-green',
        text: 'Reviewed',
        detail: review.newest ? 'this version' : '',
      }
    case 'earlier':
      return {
        icon: 'log-days',
        tone: 'text-muted',
        text: 'An earlier version was reviewed',
        detail: '',
      }
    case 'pending':
      return {
        icon: 'waiting',
        tone: 'text-slate',
        text: 'Reviewed',
        detail: 'GitHub’s checks are not done',
      }
    case 'failed':
      return {
        icon: 'error',
        tone: 'text-coral',
        text: 'Review failed',
        detail: review.failure ?? phaseText({ step: review.step }),
      }
    case 'stopped':
      return {
        icon: 'stop_outline',
        tone: 'text-muted',
        text: 'Review stopped',
        detail: phaseText({ step: review.step }),
      }
    case 'none':
      return {
        icon: 'minus',
        tone: 'text-muted',
        text: 'Not reviewed',
        detail: '',
      }
  }
}

export function versionText({ review }: { review: PageReview }): string {
  const {
    head = 'This version',
    newest,
  } = review

  switch (review.state) {
    case 'running':
      return `Reviewing ${review.head ?? 'the change'}, ${phaseText({ step: review.step })}`
    case 'earlier':
      return `${head} was reviewed, ${newest} is the newest`
    case 'pending':
      return `${head} was read, GitHub’s checks are not done`
    case 'failed':
      return `${head} did not pass`
    case 'stopped':
      return `The review of ${review.head ?? 'this version'} stopped`
    default:
      return newest ? `${head} is the newest version` : `${head} was reviewed`
  }
}
