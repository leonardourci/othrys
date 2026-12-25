#!/usr/bin/env node
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { appendFileSync, existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const REASONS = {
  200: 'OK',
  304: 'Not Modified',
  401: 'Unauthorized',
  403: 'Forbidden',
  404: 'Not Found',
  429: 'Too Many Requests',
}
const CODES = {
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  VALIDATION_ERROR: 422,
}
const NOT_LOGGED_IN = 4
const args = process.argv.slice(2)
const body = args.includes('--input') ? readFileSync(
  0,
  'utf8',
) : undefined
const method = args.includes('--method') ? args[args.indexOf('--method') + 1] : 'GET'
const [
  path,
  ...fields
] = args.includes('--method') ? args.slice(args.indexOf('--method') + 2) : args.slice(-1)
const graphql = path === 'graphql' ? JSON.parse(body) : undefined
const variables = Object.entries(graphql?.variables ?? {})
const mistyped = variables.find(([
  name,
  value,
]) => graphql.query.includes(`$${name}:String!`) && typeof value !== 'string')?.[0]
const known = args.find(arg => arg.startsWith('If-None-Match: '))?.slice('If-None-Match: '.length)
const root = process.env.OTHRYS_FAKE_GITHUB

const answer = ({
  status,
  headers = {},
  body = '',
}) => {
  if (method === 'GET' && root && existsSync(root)) {
    appendFileSync(
      join(
        root,
        'rest-calls.jsonl',
      ),
      `${JSON.stringify({
        path,
        status,
      })}\n`,
    )
  }

  const lines = Object.entries({
    'Content-Type': 'application/json; charset=utf-8',
    'X-Ratelimit-Limit': '5000',
    'X-Ratelimit-Remaining': '4996',
    'X-Ratelimit-Resource': 'core',
    ...headers,
  }).map(([
    name,
    value,
  ]) => `${name}: ${value}\r\n`)
  process.stdout.write(`HTTP/2.0 ${status} ${REASONS[status] ?? 'Error'}\n${lines.join('')}\r\n${body}`)

  if (status !== 200) {
    process.stderr.write(`gh: HTTP ${status}\n`)
  }

  process.exitCode = status === 200 ? 0 : 1
}

const refusalFile = join(
  root ?? '',
  'refusal.json',
)
const refusal = root && existsSync(refusalFile) ? JSON.parse(readFileSync(
  refusalFile,
  'utf8',
)) : undefined

const askFake = ({ request }) => {
  const script = process.env.OTHRYS_FAKE_GH_ANSWERS

  return script ? spawnSync(
    process.execPath,
    [
      script,
      ...request,
    ],
    {
      encoding: 'utf8',
      input: body,
      maxBuffer: Infinity,
    },
  ).stdout ?? '' : ''
}

const notLoggedIn = () => {
  console.error('To get started with GitHub CLI, please run:  gh auth login')
  process.exitCode = NOT_LOGGED_IN
}

const answerFromFake = () => {
  const stdout = askFake({
    request: [
      'api',
      ...method === 'GET' ? [] : [method],
      path,
      ...fields,
      ...graphql ? [
        `query=${graphql.query}`,
        ...variables.map(([
          name,
          value,
        ]) => `${name}=${value}`),
      ] : [],
      '--full',
    ],
  })
  const encoded = /^payload: (.+)$/m.exec(stdout)?.[1]

  if (encoded) {
    const body = JSON.parse(encoded)
    const etag = `W/"${createHash('sha256').update(body)
      .digest('hex')}"`
    const unchanged = method === 'GET' && known === etag
    answer({
      status: unchanged ? 304 : 200,
      headers: { Etag: etag },
      body: unchanged ? '' : body,
    })

    return
  }

  const code = /^code: (\S+)$/m.exec(stdout)?.[1]
  const status = Number(/\bHTTP (\d{3})\b/.exec(stdout)?.[1] ?? CODES[code])

  const message = /^error: (.+)$/m.exec(stdout)?.[1]

  if (path === 'graphql' && code === 'NOT_FOUND') {
    answer({
      status: 200,
      body: JSON.stringify({
        data: { repository: null },
        errors: [
          {
            type: code,
            message,
          },
        ],
      }),
    })
    process.exitCode = 1

    return
  }

  if (status) {
    answer({
      status,
      body: JSON.stringify({
        message: message ?? REASONS[status],
        status: String(status),
      }),
    })

    return
  }

  if (code === 'AUTH_REQUIRED') {
    notLoggedIn()

    return
  }

  console.error('error connecting to api.github.com')
  process.exitCode = 1
}

const runOther = () => {
  const stdout = askFake({ request: args })
  const code = /^code: (\S+)$/m.exec(stdout)?.[1]

  if (code === 'AUTH_REQUIRED') {
    notLoggedIn()
  } else if (/^error: /m.test(stdout)) {
    console.error(stdout)
    process.exitCode = 1
  }
}

if (args[0] !== 'api') {
  runOther()
} else if (refusal && path.includes(refusal.path)) {
  answer({
    status: refusal.status,
    headers: refusal.headers,
    body: JSON.stringify({
      message: refusal.message,
      status: String(refusal.status),
    }),
  })
} else if (mistyped) {
  answer({
    status: 200,
    body: JSON.stringify({ errors: [{ message: `Variable $${mistyped} of type String! was provided invalid value` }] }),
  })
} else {
  answerFromFake()
}
