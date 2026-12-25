import type { TitanProject } from '#projects/model.ts'
import type { Card } from '#tasks/model.ts'
import type { EventBase } from '#store/events.ts'

export const LINK_KINDS = [
  'github_pr',
  'linear',
  'url',
] as const

type LinkKind = (typeof LINK_KINDS)[number]

export const LINK_STATES = [
  'open',
  'merged',
  'closed',
] as const

export type LinkState = (typeof LINK_STATES)[number]

export const OUTCOME_STATES = [
  'done',
  'cancelled',
] as const

type OutcomeState = (typeof OUTCOME_STATES)[number]

export interface PendingWorkflow {
  id: string
  status: string
  since?: string
}

export interface Link {
  src?: 'branch' | 'worker' | 'owner'
  kind: LinkKind
  url: string
  aliases?: string[]
  canonicalUrlObservedAt?: string
  number?: number
  title?: string
  state?: LinkState
  linkedAt?: string
  checkedAt?: string
  draft?: boolean
  // A followed pull request's last seen checks summary and comment count, so only changes reach its worker.
  checks?: string
  pendingChecksSince?: string
  checksHead?: string
  // The last cancelled run its worker was told about, as run:check.
  cancelledRun?: string
  checksVerificationUnavailable?: boolean
  pendingWorkflows?: PendingWorkflow[]
  workflowTimingUnavailable?: boolean
  comments?: number
  conflicts?: boolean
  changesRequested?: string[]
  reviewedReviewCount?: number
  unread?: {
    since: string
    reason: string
    clear: string
  }
  mergeAttempt?: {
    outcome: 'merged' | 'queued' | 'unknown'
    head: string
    requestedAt: string
    by?: string
    detail?: string
  }
  mergeProof?: {
    head: string
    commit: string
    mergedAt?: string
    confirmedAt: string
  }
}

function pullRequestCanonicalizer({ cards }: {
  cards: Card[]
}): ({ url }: { url: string }) => string {
  const links = cards.flatMap(card => card.links)
    .filter(link => link.kind === 'github_pr' && link.aliases?.length)
    .toSorted((
      a,
      b,
    ) => (b.checkedAt ?? '').localeCompare(a.checkedAt ?? '')
      || a.url.localeCompare(b.url))
  const linksByUrl = new Map<string, number[]>()
  const urlsByLink = links.map(link => [
    link.url,
    ...(link.aliases ?? []),
  ])
  const answers = new Map<string, string>()

  for (const [
    index,
    urls,
  ] of urlsByLink.entries()) {
    for (const url of urls) {
      const matchingLinks = linksByUrl.get(url)

      if (matchingLinks) {
        matchingLinks.push(index)
      } else {
        linksByUrl.set(
          url,
          [index],
        )
      }
    }
  }

  return ({ url }) => {
    const known = answers.get(url)

    if (known !== undefined) {
      return known
    }

    const knownUrls = new Set([url])
    const visitedLinks = new Set<number>()
    let firstLink = links.length

    for (const knownUrl of knownUrls) {
      for (const index of linksByUrl.get(knownUrl) ?? []) {
        if (visitedLinks.has(index)) {
          continue
        }

        visitedLinks.add(index)
        firstLink = Math.min(
          firstLink,
          index,
        )

        for (const linkedUrl of urlsByLink[index] ?? []) {
          knownUrls.add(linkedUrl)
        }
      }
    }

    const canonical = links[firstLink]?.url ?? url

    for (const knownUrl of knownUrls) {
      answers.set(
        knownUrl,
        canonical,
      )
    }

    return canonical
  }
}

export const canonicalPullRequestUrl = ({
  cards,
  url,
}: {
  cards: Card[]
  url: string
}): string => pullRequestCanonicalizer({ cards })({ url })

export function readyForReview({ link }: { link: Link }): boolean {
  return link.kind === 'github_pr' && link.state === 'open' && link.draft === false
    && !link.checksVerificationUnavailable
}

export function newlyConflicting({
  before,
  after,
}: {
  before?: Link | null
  after: Link
}): boolean {
  return after.state === 'open' && after.conflicts === true && before?.conflicts !== true
}

export function newChangeRequests({
  before,
  after,
}: {
  before?: Link | null
  after: Link
}): string[] {
  const baseline = before?.changesRequested

  if (after.state !== 'open' || baseline === undefined) {
    return []
  }

  return (after.changesRequested ?? []).filter(login => !baseline.includes(login))
}

export interface Outcome {
  state: OutcomeState
  note?: string
}

export const completedOutcome = ({ outcome }: { outcome?: Outcome | null }): boolean =>
  outcome?.state === 'done' || outcome?.state === 'cancelled'

export const doneSince = ({ card }: { card: Pick<Card, 'outcome' | 'doneAt'> }): string | undefined =>
  completedOutcome({ outcome: card.outcome }) ? card.doneAt : undefined

// How a project's work lands: a pull request, or a commit on the task's branch only.
export const LANDINGS = [
  'pr',
  'branch',
] as const

export type Landing = (typeof LANDINGS)[number]

export const MERGERS = [
  'owner',
  'titan',
  'auto',
] as const

export type Merger = (typeof MERGERS)[number]

export interface LandingRule {
  landing: Landing
  merge: Merger
}

const DEFAULT_LANDING: Landing = 'pr'

const DEFAULT_MERGER: Merger = 'owner'

// A project saved before landing rules lands through a pull request the owner merges.
export function landingRule({ project }: { project: Pick<TitanProject, 'landing' | 'merge'> }): LandingRule {
  return {
    landing: project.landing ?? DEFAULT_LANDING,
    merge: project.merge ?? DEFAULT_MERGER,
  }
}

// The owner's rule for this task when one was recorded, otherwise its project's.
export function cardLanding({
  card,
  projects,
}: {
  card: Card
  projects: TitanProject[]
}): LandingRule | undefined {
  if (card.landing) {
    return card.landing
  }

  const project = projects.find(p => !p.detached && p.path && p.name === card.project)

  return project ? landingRule({ project }) : undefined
}

// The checks line ("3 passed, 1 failed, 1 cancelled, 1 skipped, 6 total"), counted.
function checkTally({ checks }: { checks?: string }) {
  const count = ({ word }: { word: string }) => Number(new RegExp(`(\\d+) ${word}`).exec(checks ?? '')?.[1] ?? 0)

  return {
    passed: count({ word: 'passed' }),
    failed: count({ word: 'failed' }),
    cancelled: count({ word: 'cancelled' }),
    skipped: count({ word: 'skipped' }),
    total: count({ word: 'total' }),
  }
}

export function failedChecks({ checks }: { checks?: string }): number {
  return checkTally({ checks }).failed
}

// Whatever is neither passed, failed, cancelled nor skipped is still running.
export function pendingChecks({ checks }: { checks?: string }): number {
  const {
    passed,
    failed,
    cancelled,
    skipped,
    total,
  } = checkTally({ checks })

  return Math.max(
    0,
    total - passed - failed - cancelled - skipped,
  )
}

// At least one check passed, failed or was cancelled, so the line reports a real run rather than none or only skips.
export function ranChecks({ checks }: { checks?: string }): boolean {
  const {
    passed,
    failed,
    cancelled,
  } = checkTally({ checks })

  return passed + failed + cancelled > 0
}

// Every check ended, none failed and at least one was cancelled.
export function checksCancelled({ checks }: { checks?: string }): boolean {
  const {
    failed,
    cancelled,
  } = checkTally({ checks })

  return cancelled > 0 && failed === 0 && pendingChecks({ checks }) === 0
}

export function checksGreen({ checks }: { checks?: string }): boolean {
  const {
    failed,
    cancelled,
  } = checkTally({ checks })

  return ranChecks({ checks }) && failed + cancelled + pendingChecks({ checks }) === 0
}

export type LinkedEvent = EventBase & {
  type: 'card.linked'
  data: {
    url: string
    before: Link | null
    after: Link | null
  }
}

// Keeps the card's title, workspace, tags and links as they were when the outcome
// was recorded, so history stays readable after later edits.
export type OutcomeEvent = EventBase & {
  type: 'card.outcome'
  data: {
    before: Outcome | null
    after: Outcome | null
    closes?: string[]
    card: {
      title: string
      workspace: string
      tags: string[]
      links: Link[]
    }
  }
}
