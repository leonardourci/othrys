import { pullRequestRef } from '#github/pull-request.ts'
import { readSettingsFile } from '#settings/file.ts'
import type { TitanState } from '#store/model.ts'
import type { Link } from '#tasks/delivery/model.ts'
import type { Card } from '#tasks/model.ts'
import type { PageReview } from './model.ts'
import { observedChanges, observedTask } from './observed.ts'
import { reviewedLink, shortCommit, type Review } from './review.ts'
import { deslopOn } from './switch.ts'

const short = ({ commit }: { commit?: string }) => commit && shortCommit({ commit })

function pageReview({
  review,
  link,
}: {
  review: Review
  link?: Link
}): PageReview {
  const outdated = review.state === 'passed' && review.head !== undefined
    && link?.checksHead !== undefined && link.checksHead !== review.head
  const number = link?.number ?? review.number

  return {
    run: review.run,
    name: number === undefined ? review.branch : `#${number}`,
    state: outdated ? 'earlier' : review.state,
    step: review.step,
    failure: review.failure,
    questions: review.questions && {
      open: review.questions.open,
      blockers: review.questions.blockers,
    },
    head: short({ commit: review.head }),
    newest: short({ commit: link?.checksHead }),
    at: review.state === 'running' ? review.startedAt : review.updatedAt,
  }
}

function cardReviews({ card }: { card: Card }): PageReview[] {
  const {
    reviews,
    projectUsesDeslop,
  } = observedTask({ task: card.id })
  const rows = reviews.flatMap(review => {
    const link = reviewedLink({
      review,
      links: card.links,
    })

    return link?.state === 'closed' ? [] : [
      {
        link,
        row: pageReview({
          review,
          link,
        }),
      },
    ]
  })
  const reviewed = new Set(rows.map(({ link }) => link?.url))
  const unreviewed = projectUsesDeslop ? card.links.filter(link =>
    link.kind === 'github_pr' && link.state === 'open' && !reviewed.has(link.url)) : []

  return [
    ...rows.map(({ row }) => row),
    ...unreviewed.map(link => ({
      name: `#${link.number ?? pullRequestRef({ url: link.url })?.number}`,
      state: 'none' as const,
    })),
  ]
}

// Lays what was last read about the reviews over the cards, for the page only. A card without news keeps its identity.
type LayReviews = ({ state }: { state: TitanState }) => TitanState

export function createReviewedCards({ titanId }: { titanId: string }): LayReviews {
  const shownCards = new Map<string, {
    card: Card
    text: string
    shown: Card
  }>()
  let latest: {
    state: TitanState
    changes: number
    settings: number
    shown: TitanState
  } | undefined

  const shownCard = ({ card }: { card: Card }): Card => {
    const { projectUsesDeslop } = observedTask({ task: card.id })
    const on = deslopOn({
      titanId,
      card,
    })
    const reviews = on ? cardReviews({ card }) : []

    if (!projectUsesDeslop && !reviews.length) {
      shownCards.delete(card.id)

      return card
    }

    const facts: Pick<Card, 'reviews' | 'reviewSwitch'> = {
      reviews,
      reviewSwitch: projectUsesDeslop ? on : undefined,
    }
    const text = JSON.stringify(facts)
    const known = shownCards.get(card.id)

    if (known?.card === card && known.text === text) {
      return known.shown
    }

    const shown = {
      ...card,
      ...facts,
    }
    shownCards.set(
      card.id,
      {
        card,
        text,
        shown,
      },
    )

    return shown
  }

  return ({ state }) => {
    const changes = observedChanges()
    const settings = readSettingsFile().revision
    const known = latest?.state === state && latest.changes === changes
      && latest.settings === settings

    if (latest && known) {
      return latest.shown
    }

    const cards = Object.fromEntries(Object.entries(state.cards).map(([
      id,
      card,
    ]) => [
      id,
      shownCard({ card }),
    ]))
    const shown = {
      ...state,
      cards,
    }
    latest = {
      state,
      changes,
      settings,
      shown,
    }

    return shown
  }
}
