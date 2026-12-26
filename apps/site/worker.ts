// Cloudflare serves the pages by itself; this Worker only answers how many stars the repository has.
const REPOSITORY = 'https://api.github.com/repos/leonardourci/othrys'
const GITHUB_LIMIT_MS = 2_000
// GitHub counts reads per address, and Cloudflare's are shared: a second try often leaves from another one.
const TRIES = 2
const FRESH_SECONDS = 600
const RETRY_SECONDS = 60
const KEPT_SECONDS = 7 * 24 * 60 * 60

interface Assets {
  ASSETS: { fetch: typeof fetch }
}

interface Context {
  // eslint-disable-next-line othrys/object-params -- Cloudflare owns the signature.
  waitUntil(work: Promise<unknown>): void
}

interface KeptStars {
  stars: number
  readAt: number
}

export type StarsCache = Pick<Cache, 'match' | 'put'>

const starsAnswer = ({
  stars,
  seconds,
}: {
  stars: number | null
  seconds: number
}) => Response.json(
  { stars },
  { headers: { 'Cache-Control': `public, max-age=${seconds}` } },
)

async function askGitHub(): Promise<number | null> {
  try {
    const answer = await fetch(
      REPOSITORY,
      {
        headers: {
          'Accept': 'application/vnd.github+json',
          'User-Agent': 'othrys-site',
        },
        signal: AbortSignal.timeout(GITHUB_LIMIT_MS),
      },
    )

    if (!answer.ok) {
      return null
    }

    const { stargazers_count: stars } = await answer.json() as { stargazers_count?: unknown }

    return Number.isInteger(stars) ? stars as number : null
  } catch {
    // Slow or away: the page shows its button without a number.
    return null
  }
}

async function readStars(): Promise<number | null> {
  for (let attempt = 0; attempt < TRIES; attempt++) {
    const stars = await askGitHub()

    if (stars !== null) {
      return stars
    }
  }

  return null
}

// The last number GitHub gave stays for a week, so a refused read shows it instead of nothing.
export async function answerStars({
  cache,
  key,
  now,
  context,
}: {
  cache: StarsCache
  key: string
  now: number
  context: Context
}): Promise<Response> {
  const kept = await (await cache.match(key))?.json() as KeptStars | undefined

  if (kept && now - kept.readAt < FRESH_SECONDS * 1000) {
    return starsAnswer({
      stars: kept.stars,
      seconds: FRESH_SECONDS,
    })
  }

  const stars = await readStars()

  if (stars === null) {
    return starsAnswer({
      stars: kept?.stars ?? null,
      seconds: RETRY_SECONDS,
    })
  }

  const read: KeptStars = {
    stars,
    readAt: now,
  }
  context.waitUntil(cache.put(
    key,
    Response.json(
      read,
      { headers: { 'Cache-Control': `public, max-age=${KEPT_SECONDS}` } },
    ),
  ))

  return starsAnswer({
    stars,
    seconds: FRESH_SECONDS,
  })
}

export default {
  // eslint-disable-next-line othrys/object-params -- Cloudflare owns the signature.
  fetch(
    request: Request,
    { ASSETS }: Assets,
    context: Context,
  ): Promise<Response> {
    const {
      pathname,
      origin,
    } = new URL(request.url)

    if (pathname !== '/stars') {
      return ASSETS.fetch(request)
    }

    const { default: cache } = caches as unknown as { default: StarsCache }

    return answerStars({
      cache,
      key: `${origin}/kept-stars`,
      now: Date.now(),
      context,
    })
  },
}
