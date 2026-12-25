import { log } from '#core/diagnostics.ts'
import { runFile } from '#core/run-process.ts'
import { resolve } from 'node:path'

const CALL_TIMEOUT_MS = 30_000
const MAX_ANSWER_BYTES = 64 * 1024 * 1024
const API_PAGE_SIZE = 100
const KEPT_ANSWERS = 500
const MS_PER_SECOND = 1000
const MS_PER_MINUTE = 60 * MS_PER_SECOND
const UNNAMED_WAIT_MS = MS_PER_MINUTE
const GH_NOT_LOGGED_IN = 4
const REFUSED = 'RATE_LIMITED'
const ERROR_CODES: Record<number, string | undefined> = {
  401: 'AUTH_REQUIRED',
  403: 'FORBIDDEN',
  404: 'NOT_FOUND',
  422: 'VALIDATION_ERROR',
}
const MISSING_REPOSITORY = /^Could not resolve to a Repository\b/

type Allowance = 'rest' | 'graphql'

type Answer = {
  status: number
  headers: Map<string, string>
  body: string
}

const keptAnswers = new Map<string, {
  etag: string
  body: string
}>()
const refusedUntil = new Map<Allowance, number>()

class GithubError extends Error {
  code: string

  constructor({
    code,
    message,
  }: {
    code: string
    message: string
  }) {
    super(message)
    this.code = code
  }
}

export function githubRefused({ error }: { error: unknown }): boolean {
  return error instanceof GithubError && error.code === REFUSED
}

export function gh() {
  const override = process.env.OTHRYS_GH

  return override ? resolve(override) : 'gh'
}

export function githubErrorCode({ error }: { error: unknown }): string | undefined {
  if (error instanceof GithubError) {
    return error.code
  }

  const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined

  if (code === 'ENOENT') {
    return 'GH_NOT_INSTALLED'
  }

  return code === GH_NOT_LOGGED_IN ? 'AUTH_REQUIRED' : undefined
}

function refusal({ until }: { until: number }): GithubError {
  const time = new Date(Math.ceil(until / MS_PER_MINUTE) * MS_PER_MINUTE).toISOString()
    .slice(
      11,
      16,
    )

  return new GithubError({
    code: REFUSED,
    message: `GitHub refuses this account's requests because its limit is used up; it answers again at ${time} UTC`,
  })
}

function refuse({
  allowance,
  until,
}: {
  allowance: Allowance
  until: number
}): never {
  const waitUntil = Math.max(
    refusedUntil.get(allowance) ?? 0,
    until,
  )
  refusedUntil.set(
    allowance,
    waitUntil,
  )
  log({
    level: 'warn',
    operation: 'github.refused',
    name: allowance,
    ms: waitUntil - Date.now(),
  })

  throw refusal({ until: waitUntil })
}

function assertAnswering({ allowance }: { allowance: Allowance }): void {
  const until = refusedUntil.get(allowance)

  if (until === undefined) {
    return
  }

  if (Date.now() < until) {
    throw refusal({ until })
  }

  refusedUntil.delete(allowance)
}

function parseAnswer({ output }: { output: string }): Answer | undefined {
  const end = /\r?\n\r?\n/.exec(output)
  const [
    first = '',
    ...lines
  ] = output.slice(
    0,
    end?.index,
  ).split(/\r?\n/)
  const status = /^HTTP\/\S+ (\d{3})\b/.exec(first)?.[1]

  if (!status) {
    return undefined
  }

  return {
    status: Number(status),
    headers: new Map(lines.map(line => {
      const colon = line.indexOf(':')

      return [
        line.slice(
          0,
          colon,
        ).toLowerCase(),
        line.slice(colon + 1).trim(),
      ]
    })),
    body: end ? output.slice(end.index + end[0].length) : '',
  }
}

function errorMessage({ body }: { body: string }): string {
  try {
    const { message } = JSON.parse(body) as { message?: unknown }

    return typeof message === 'string' ? message : ''
  } catch (error) {
    if (!(error instanceof SyntaxError)) {
      throw error
    }

    return ''
  }
}

function refusedUntilTime({
  answer,
  message,
}: {
  answer: Answer
  message: string
}): number | undefined {
  if (answer.status !== 403 && answer.status !== 429) {
    return undefined
  }

  const retryAfter = Number(answer.headers.get('retry-after'))

  if (retryAfter > 0) {
    return Date.now() + retryAfter * MS_PER_SECOND
  }

  const reset = Number(answer.headers.get('x-ratelimit-reset'))

  if (answer.headers.get('x-ratelimit-remaining') === '0' && reset > 0) {
    return Math.max(
      reset * MS_PER_SECOND,
      Date.now() + MS_PER_SECOND,
    )
  }

  if (answer.headers.get('x-ratelimit-remaining') === '0' || /rate limit/i.test(message)) {
    return Date.now() + UNNAMED_WAIT_MS
  }

  return undefined
}

async function runGh({
  args,
  body,
  cacheMs,
}: {
  args: string[]
  body?: unknown
  cacheMs?: number
}): Promise<Answer> {
  let output: string
  let failure: unknown

  try {
    const result = await runFile({
      command: gh(),
      args: [
        'api',
        '-i',
        ...args,
        ...body === undefined ? [] : [
          '--input',
          '-',
        ],
      ],
      input: body === undefined ? undefined : JSON.stringify(body),
      cacheMs,
      options: {
        timeout: CALL_TIMEOUT_MS,
        maxBuffer: MAX_ANSWER_BYTES,
      },
    })
    output = result.stdout
  } catch (error) {
    const { stdout } = error as { stdout?: unknown }
    output = typeof stdout === 'string' ? stdout : ''
    failure = error
  }

  const answer = parseAnswer({ output })

  if (answer) {
    return answer
  }

  if ((failure as { code?: unknown } | undefined)?.code === GH_NOT_LOGGED_IN) {
    throw new GithubError({
      code: 'AUTH_REQUIRED',
      message: 'gh is not logged in to GitHub',
    })
  }

  throw failure ?? new Error('gh returned no HTTP answer')
}

function keep({
  path,
  answer,
}: {
  path: string
  answer: Answer
}): void {
  const etag = answer.headers.get('etag')
  keptAnswers.delete(path)

  if (!etag) {
    return
  }

  keptAnswers.set(
    path,
    {
      etag,
      body: answer.body,
    },
  )

  if (keptAnswers.size > KEPT_ANSWERS) {
    const [oldest] = keptAnswers.keys()
    keptAnswers.delete(oldest!)
  }
}

function answerValue({
  answer,
  allowance,
}: {
  answer: Answer
  allowance: Allowance
}): unknown {
  if (answer.status >= 200 && answer.status < 300) {
    return JSON.parse(answer.body)
  }

  const message = errorMessage({ body: answer.body })
  const until = refusedUntilTime({
    answer,
    message,
  })

  if (until !== undefined) {
    refuse({
      allowance,
      until,
    })
  }

  throw new GithubError({
    code: ERROR_CODES[answer.status] ?? `HTTP_${answer.status}`,
    message: `HTTP ${answer.status}: ${message || 'GitHub gave no reason'}`,
  })
}

function graphqlValue({ answer }: { answer: Answer }): unknown {
  const value = answerValue({
    answer,
    allowance: 'graphql',
  }) as {
    errors?: {
      type?: string
      message: string
    }[]
  }
  const [error] = value.errors ?? []

  if (!error) {
    return value
  }

  if (/rate limit/i.test(error.message)) {
    refuse({
      allowance: 'graphql',
      until: Date.now() + UNNAMED_WAIT_MS,
    })
  }

  throw new GithubError({
    code: MISSING_REPOSITORY.test(error.message) ? 'REPO_NOT_FOUND' : error.type ?? 'GRAPHQL_ERROR',
    message: error.message,
  })
}

async function readGithub({
  path,
  fresh,
}: {
  path: string
  fresh: boolean
}): Promise<unknown> {
  assertAnswering({ allowance: 'rest' })
  const kept = keptAnswers.get(path)
  const answer = await runGh({
    args: [
      ...kept ? [
        '-H',
        `If-None-Match: ${kept.etag}`,
      ] : [],
      path,
    ],
    cacheMs: fresh ? undefined : 0,
  })

  if (answer.status === 304 && kept) {
    return JSON.parse(kept.body)
  }

  const value = answerValue({
    answer,
    allowance: 'rest',
  })
  keep({
    path,
    answer,
  })

  return value
}

export async function githubApi({
  args,
  fresh = false,
  body,
}: {
  args: string[]
  fresh?: boolean
  body?: unknown
}): Promise<unknown> {
  const [path] = args

  if (args.length === 1 && path?.startsWith('/')) {
    return await readGithub({
      path,
      fresh,
    })
  }

  const [
    method,
    route,
    ...fields
  ] = args
  assertAnswering({ allowance: 'rest' })

  return answerValue({
    answer: await runGh({
      args: [
        '--method',
        method!,
        route!,
        ...fields,
      ],
      body,
    }),
    allowance: 'rest',
  })
}

// Sends the variables as JSON: `gh api --field` turns a name made only of digits into a number, which GitHub refuses.
export async function githubQuery({
  query,
  variables,
}: {
  query: string
  variables?: Record<string, string | number>
}): Promise<unknown> {
  assertAnswering({ allowance: 'graphql' })

  return graphqlValue({
    answer: await runGh({
      args: [
        '--method',
        'POST',
        'graphql',
      ],
      body: {
        query,
        variables: Object.fromEntries(Object.entries(variables ?? {}).map(([key, value]) => [key, /^[0-9]+$/.test(String(value)) ? Number(value) : value])),
      },
    }),
  })
}

export async function githubApiPages({
  path,
  key,
}: {
  path: string
  key?: string
}): Promise<unknown[]> {
  const result: unknown[] = []
  const separator = path.includes('?') ? '&' : '?'

  for (let page = 1; ; page++) {
    const pagePath = `${path}${separator}per_page=${API_PAGE_SIZE}&page=${page}`
    const value = await githubApi({ args: [pagePath] })
    let items: unknown = value

    if (key) {
      if (!value || typeof value !== 'object' || Array.isArray(value)) {
        throw new Error('expected a GitHub object')
      }

      items = (value as Record<string, unknown>)[key]
    }

    if (!Array.isArray(items)) {
      throw new Error('expected a GitHub list')
    }

    result.push(...items)

    if (items.length < API_PAGE_SIZE) {
      return result
    }
  }
}
