import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { onTestFinished, vi } from 'vitest'

// KEEP: answers as lavish-axi 0.1.96 does. Like it, a file it cannot pack stays as a reference and the export still succeeds.
export function fakeLavish(): void {
  const folder = mkdtempSync(join(
    tmpdir(),
    'lavish-',
  ))
  writeFileSync(
    join(
      folder,
      'lavish-axi',
    ),
    `#!/usr/bin/env node
const { existsSync, readFileSync, statSync, writeFileSync } = require('node:fs')
const [action, page, flag, packed] = process.argv.slice(2)
if (action !== 'export' || flag !== '--out') process.exit(78)
if (!existsSync(page)) {
  console.log('error: "File not found: ' + page + '"\\ncode: NOT_FOUND')
  process.exit(1)
}
writeFileSync(packed, readFileSync(page))
console.log(['export:', '  source: ' + page, '  output: ' + packed, '  bytes: ' + statSync(packed).size, '  unresolved_local_assets: 0', '  notices: 0'].join('\\n'))
`,
    { mode: 0o755 },
  )
  vi.stubEnv(
    'PATH',
    `${folder}:${process.env.PATH}`,
  )
  onTestFinished(() => {
    vi.unstubAllEnvs()
  })
}
