import { inform } from '#app/command-notices.ts'
import type { TitanEvent, TitanState } from '#app/model.ts'
import type { Card } from '#tasks/model.ts'
import { titanEvent } from '#titan/titan.ts'

const repositoryOf = ({ url }: { url: string }) =>
  /^https:\/\/github\.com\/([^/]+\/[^/]+)\/pull\/\d+/.exec(url)?.[1]?.toLowerCase()

// A pull request's column is the one whose GitHub list holds its repository; with none or two, the card stays put.
export function pullRequestColumn({
  state,
  card,
  url,
  meta,
}: {
  state: TitanState
  card: Card
  url: string
  meta: Pick<TitanEvent, 'at' | 'actor'>
}): TitanEvent | undefined {
  const repository = repositoryOf({ url })

  if (!repository) {
    return undefined
  }

  const claims = (state.projects ?? []).filter(project => !project.detached
    && project.github?.some(linked => linked.toLowerCase() === repository))
    .map(project => project.name)

  if (card.project) {
    if (claims.length && !claims.includes(card.project)) {
      inform({
        task: card.id,
        reason: `${url} belongs to column ${claims.join(', ')} by its repository; the task stays in ${card.project}`,
        clear: 'Move the task or fix the GitHub links in settings.json',
      })
    }

    return undefined
  }

  if (claims.length !== 1) {
    inform({
      task: card.id,
      reason: claims.length ? `${repository} is linked by columns ${claims.join(', ')}, so ${url} joins none` : `No column links ${repository}, so the task stays in Ideas`,
      clear: 'Give the repository to one column under projects.<name>.github in settings.json',
    })

    return undefined
  }

  const decision = titanEvent({
    state,
    meta,
    cardId: card.id,
    change: {
      type: 'task.project',
      data: {
        before: null,
        after: claims[0]!,
      },
    },
  })

  return 'event' in decision ? decision.event : undefined
}
