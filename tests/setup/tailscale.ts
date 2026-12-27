import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, onTestFinished, vi } from 'vitest'

const SERVE_ANSWERS = {
  started: {
    text: 'Serve started and running in the background.',
    exit: 0,
  },
  off: {
    text: `Serve is not enabled on your tailnet.
To enable, visit:

         https://login.tailscale.com/f/serve?node=nTEST`,
    exit: 0,
  },
  refused: {
    text: 'error: sending serve config: Access denied: serve config denied',
    exit: 1,
  },
}

export function fakeTailscale({
  status,
  serve,
  statusExit = 0,
  serveBg,
}: {
  status: unknown
  serve: unknown
  statusExit?: number
  serveBg?: {
    answer: keyof typeof SERVE_ANSWERS
    then?: unknown
  }
}): { serveRuns(): string[] } {
  const folder = mkdtempSync(join(
    tmpdir(),
    'ts-',
  ))
  writeFileSync(
    join(
      folder,
      'status.json',
    ),
    status === undefined ? '' : JSON.stringify(status),
  )
  writeFileSync(
    join(
      folder,
      'serve.json',
    ),
    serve === undefined ? '' : JSON.stringify(serve),
  )
  const nextServe = join(
    folder,
    'next-serve.json',
  )

  if (serveBg?.then !== undefined) {
    writeFileSync(
      nextServe,
      JSON.stringify(serveBg.then),
    )
  }

  const answer = serveBg && SERVE_ANSWERS[serveBg.answer]
  const serveBgCase = answer ? `"serve --bg "*) echo "$*" >> "${folder}/serve-runs"
[ -f "${nextServe}" ] && cp "${nextServe}" "${folder}/serve.json"
echo '${answer.text}'${answer.exit ? ' >&2' : ''}; exit ${answer.exit};;` : ''
  const runs = join(
    folder,
    'serve-runs',
  )
  const script = join(
    folder,
    'tailscale',
  )
  writeFileSync(
    script,
    `#!/bin/sh
case "$*" in
"status --json") cat "${folder}/status.json"; exit ${statusExit};;
"serve status --json") cat "${folder}/serve.json";;
${serveBgCase}
*) echo "$*" >> "${folder}/unexpected"; exit 78;;
esac
`,
  )
  chmodSync(
    script,
    0o755,
  )
  vi.stubEnv(
    'PATH',
    `${folder}:${process.env.PATH}`,
  )
  onTestFinished(() => {
    vi.unstubAllEnvs()
    expect(existsSync(join(
      folder,
      'unexpected',
    ))).toBe(false)
  })

  return {
    serveRuns: () => existsSync(runs) ? readFileSync(
      runs,
      'utf8',
    ).trim()
      .split('\n') : [],
  }
}
