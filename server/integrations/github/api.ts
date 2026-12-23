import { log } from '#core/diagnostics.ts'
import { runFile } from '#core/run-process.ts'
import { resolve } from 'node:path'

const CALL_TIMEOUT_MS = 30_000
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
}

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

export class GithubError extends Error {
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

export function ghAxi() {
  const override = process.env.OTHRYS_GH_AXI

  return override ? resolve(override) : 'gh-axi'
}

function gh() {
  const override = process.env.OTHRYS_GH

  return override ? resolve(override) : 'gh'
}

export function githubErrorCode({ error }: { error: unknown }): string | undefined {
  if (error instanceof GithubError) {
    return error.code
  }

  if (!error || typeof error !== 'object') {
    return undefined
  }

  const {
    stdout,
    stderr,
  } = error as {
    stdout?: unknown
    stderr?: unknown
  }

  for (const output of [
    stdout,
    stderr,
  ]) {
    const code = typeof output === 'string' ? /^code: (\S+)[ \t]*\r?$/m.exec(output)?.[1] : undefined

    if (code) {
      return code
    }
  }

  return undefined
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
  path,
  etag,
  fresh,
}: {
  path: string
  etag?: string
  fresh: boolean
}): Promise<Answer> {
  let output: string
  let failure: unknown

  try {
    const result = await runFile({
      command: gh(),
      args: [
        'api',
        '-i',
        ...etag ? [
          '-H',
          `If-None-Match: ${etag}`,
        ] : [],
        path,
      ],
      cacheMs: fresh ? undefined : 0,
      options: { timeout: CALL_TIMEOUT_MS },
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
    path,
    etag: kept?.etag,
    fresh,
  })

  if (answer.status === 304 && kept) {
    return JSON.parse(kept.body)
  }

  if (answer.status >= 200 && answer.status < 300) {
    keep({
      path,
      answer,
    })

    return JSON.parse(answer.body)
  }

  const message = errorMessage({ body: answer.body })
  const until = refusedUntilTime({
    answer,
    message,
  })

  if (until !== undefined) {
    refuse({
      allowance: 'rest',
      until,
    })
  }

  throw new GithubError({
    code: ERROR_CODES[answer.status] ?? `HTTP_${answer.status}`,
    message: `HTTP ${answer.status}: ${message || 'GitHub gave no reason'}`,
  })
}

async function runGhAxi({
  args,
  body,
}: {
  args: string[]
  body?: unknown
}): Promise<unknown> {
  const { stdout } = await runFile({
    command: ghAxi(),
    args: [
      'api',
      ...args,
      ...body === undefined ? [] : [
        '--input',
        '-',
      ],
      '--jq',
      '{payload: tojson}',
      '--full',
    ],
    input: body === undefined ? undefined : JSON.stringify(body),
    options: { timeout: CALL_TIMEOUT_MS },
  })
  const encoded = /^payload: (.+)$/m.exec(stdout)?.[1]

  if (!encoded) {
    throw new Error('gh-axi returned no API payload')
  }

  return JSON.parse(JSON.parse(encoded) as string) as unknown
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

  if (!args.includes('graphql')) {
    return await runGhAxi({
      args,
      body,
    })
  }

  assertAnswering({ allowance: 'graphql' })

  try {
    return await runGhAxi({
      args,
      body,
    })
  } catch (error) {
    if (githubErrorCode({ error }) === REFUSED) {
      refuse({
        allowance: 'graphql',
        until: Date.now() + UNNAMED_WAIT_MS,
      })
    }

    throw error
  }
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
