import { chmodSync, existsSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, onTestFinished, vi } from 'vitest'

export function fakeTailscale({
  status,
  serve,
  statusExit = 0,
}: {
  status: unknown
  serve: unknown
  statusExit?: number
}) {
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
}
