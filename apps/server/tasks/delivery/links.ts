import { canonicalPullRequestUrl, LINK_KINDS, LINK_STATES, type Link } from './model.ts'
import { invalid } from '#cli/command-validation.ts'
import type { TitanState, Decision } from '#store/model.ts'
import { base, type Meta } from '#cli/command-meta.ts'
import { findCard } from '#tasks/push-rules.ts'
import { isStaleLink } from './events.ts'
import { decided } from '#store/decision.ts'
import { homeRoute, isDocument } from '#documents/route.ts'
import { homeNames } from '#store/paths.ts'

const PATH = /^(?:~?\/|documents\/)/

function documentLink({
  path,
  task,
  title,
}: {
  path: string
  task?: string
  title?: string
}): Link {
  const file = homeRoute({
    path,
    task,
    homes: homeNames(),
  })

  if (!file || !isDocument({ file })) {
    throw invalid({
      message: 'only an .md or .html file in documents/ of the Othrys home or of this task\'s own folder can be linked',
      field: 'url',
    })
  }

  const link: Link = {
    kind: 'document',
    url: file,
  }

  if (title) {
    link.title = title
  }

  return link
}

export function parseLink({
  input,
  task,
}: {
  input: {
    url: string
    kind?: string
    number?: string
    title?: string
    state?: string
    checkedAt?: string
  }
  task?: string
}): Link {
  if (PATH.test(input.url)) {
    return documentLink({
      path: input.url,
      task,
      title: input.title,
    })
  }

  let url: URL

  try {
    url = new URL(input.url)
  } catch {
    throw invalid({
      message: `not a URL: ${input.url}`,
      field: 'url',
    })
  }

  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw invalid({
      message: 'link URL must be http or https',
      field: 'url',
    })
  }

  const pr = /^\/[^/]+\/[^/]+\/pull\/(\d+)\/?$/.exec(url.pathname)
  const isGitHubPr = url.hostname === 'github.com' && pr !== null
  const kind = input.kind ?? (isGitHubPr ? 'github_pr' : 'url')

  if (!(LINK_KINDS as readonly string[]).includes(kind)) {
    throw invalid({
      message: `kind must be one of ${LINK_KINDS.join(', ')}`,
      field: 'kind',
    })
  }

  if (input.state !== undefined && !(LINK_STATES as readonly string[]).includes(input.state)) {
    throw invalid({
      message: `state must be one of ${LINK_STATES.join(', ')}`,
      field: 'state',
    })
  }

  const number = input.number ?? (isGitHubPr ? pr[1] : undefined)

  if (number !== undefined && !/^\d+$/.test(number)) {
    throw invalid({
      message: 'number must be a positive integer',
      field: 'number',
    })
  }

  const link: Link = {
    kind: kind as Link['kind'],
    url: input.url,
  }

  if (number !== undefined) {
    link.number = Number(number)
  }

  if (input.title) {
    link.title = input.title
  }

  if (input.state) {
    link.state = input.state as Link['state']
  }

  if (input.checkedAt) {
    link.checkedAt = input.checkedAt
  }

  return link
}

export function decideLink(
  {
    state,
    ref,
    url,
    link,
    canonical = false,
    meta,
  }: {
    state: TitanState
    ref: string
    url: string
    link: Link | null
    canonical?: boolean
    meta: Meta
  },
): Decision {
  const card = findCard({
    state,
    ref,
  })
  const requestedUrl = url
  url = canonicalPullRequestUrl({
    cards: Object.values(state.cards),
    url,
  })
  const current = card.links.find(l => l.url === requestedUrl)
    ?? card.links.find(l => l.url === url)
  const linkUrl = link?.url ?? url
  const canonicalUrl = canonical ? linkUrl : canonicalPullRequestUrl({
    cards: Object.values(state.cards),
    url: linkUrl,
  })
  const duplicate = card.links.find(l => l.url === canonicalUrl && l !== current)

  if (!link && !current) {
    return { skipped: 'unchanged' }
  }

  const after = link ? {
    ...duplicate,
    ...current,
    ...link,
    url: canonicalUrl,
  } : null

  if (after?.kind === 'github_pr') {
    const aliases = new Set([
      ...(current?.aliases ?? []),
      ...(duplicate?.aliases ?? []),
      ...(link?.aliases ?? []),
    ])

    if (current && current.url !== after.url) {
      aliases.add(current.url)
    }

    if (requestedUrl !== after.url) {
      aliases.add(requestedUrl)
    }

    if (canonical && current && current.url !== after.url) {
      after.canonicalUrlObservedAt = current.canonicalUrlObservedAt
        ?? duplicate?.canonicalUrlObservedAt ?? meta.at
    }

    aliases.delete(after.url)

    if (aliases.size) {
      after.aliases = [...aliases]
    } else {
      delete after.aliases
    }
  }

  if (after?.kind === 'github_pr' && current?.kind !== 'github_pr') {
    after.linkedAt = meta.at
  } else if (after && after.kind !== 'github_pr') {
    delete after.linkedAt
  }

  if (after && isStaleLink({
    current,
    next: after,
  })) {
    return { skipped: 'stale' }
  }

  return decided({
    state,
    meta,
    event: {
      ...base({
        state,
        meta,
        cardId: card.id,
      }),
      type: 'card.linked',
      data: {
        url: current?.url ?? url,
        before: current ?? null,
        after,
      },
    },
  })
}
