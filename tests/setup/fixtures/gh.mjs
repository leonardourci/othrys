#!/usr/bin/env node
// `gh api -i` for tests: takes each answer from the test's fake gh-axi and prints it as GitHub sends it.
// $OTHRYS_FAKE_GITHUB/refusal.json holds a refusal for the paths it names; rest-calls.jsonl logs every call.
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { appendFileSync, existsSync, readFileSync } from 'node:fs'
import { extname, join } from 'node:path'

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
}
const NOT_LOGGED_IN = 4
const args = process.argv.slice(2)
const path = args.at(-1)
const known = args.find(arg => arg.startsWith('If-None-Match: '))?.slice('If-None-Match: '.length)
const root = process.env.OTHRYS_FAKE_GITHUB

if (args[0] !== 'api' || args[1] !== '-i') {
  console.error(`unsupported gh command: ${args.join(' ')}`)
  process.exit(1)
}

const answer = ({
  status,
  headers = {},
  body = '',
}) => {
  if (root && existsSync(root)) {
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

const answerFromFake = () => {
  const command = process.env.OTHRYS_GH_AXI ?? 'false'
  const script = extname(command) === '.mjs'
  const request = [
    'api',
    path,
    '--full',
  ]
  const { stdout } = spawnSync(
    script ? process.execPath : command,
    script ? [
      command,
      ...request,
    ] : request,
    {
      encoding: 'utf8',
      maxBuffer: Infinity,
    },
  )
  const encoded = /^payload: (.+)$/m.exec(stdout ?? '')?.[1]

  if (encoded) {
    const body = JSON.parse(encoded)
    const etag = `W/"${createHash('sha256').update(body)
      .digest('hex')}"`
    const unchanged = known === etag
    answer({
      status: unchanged ? 304 : 200,
      headers: { Etag: etag },
      body: unchanged ? '' : body,
    })

    return
  }

  const code = /^code: (\S+)$/m.exec(stdout ?? '')?.[1]
  const status = Number(/\bHTTP (\d{3})\b/.exec(stdout ?? '')?.[1] ?? CODES[code])

  if (status) {
    answer({
      status,
      body: JSON.stringify({
        message: /^error: (.+)$/m.exec(stdout)?.[1] ?? REASONS[status],
        status: String(status),
      }),
    })

    return
  }

  if (code === 'AUTH_REQUIRED') {
    console.error('To get started with GitHub CLI, please run:  gh auth login')
    process.exitCode = NOT_LOGGED_IN

    return
  }

  console.error('error connecting to api.github.com')
  process.exitCode = 1
}

if (refusal && path.includes(refusal.path)) {
  answer({
    status: refusal.status,
    headers: refusal.headers,
    body: JSON.stringify({
      message: refusal.message,
      status: String(refusal.status),
    }),
  })
} else {
  answerFromFake()
}
