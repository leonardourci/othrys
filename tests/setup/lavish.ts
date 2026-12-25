import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { onTestFinished, vi } from 'vitest'

// KEEP: answers as lavish-axi 0.1.96 does. Like it, a file it cannot pack stays as a reference and the export still succeeds.
export function fakeLavish() {
  const folder = mkdtempSync(join(
    tmpdir(),
    'lavish-',
  ))
  const packings = join(
    folder,
    'packings',
  )
  const held = join(
    folder,
    'held',
  )
  writeFileSync(
    join(
      folder,
      'lavish-axi',
    ),
    `#!/usr/bin/env node
const { appendFileSync, existsSync, readFileSync, statSync, writeFileSync } = require('node:fs')
const { dirname, join } = require('node:path')
const [action, page, flag, packed] = process.argv.slice(2)
if (action !== 'export' || flag !== '--out') process.exit(78)
if (!existsSync(page)) {
  console.log('error: "File not found: ' + page + '"\\ncode: NOT_FOUND')
  process.exit(1)
}
appendFileSync(${JSON.stringify(packings)}, '.')
while (existsSync(${JSON.stringify(held)})) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20)
const inside = (tag, before, file) => {
  const path = join(dirname(page), file)
  return existsSync(path) ? before + 'data:image/png;base64,' + readFileSync(path, 'base64') : tag
}
writeFileSync(packed, readFileSync(page, 'utf8').replace(/(<img src=")([^":]+\\.png)/g, inside))
console.log(['export:', '  source: ' + page, '  output: ' + packed, '  bytes: ' + statSync(packed).size, '  unresolved_local_assets: 0', '  notices: 0'].join('\\n'))
`,
    { mode: 0o755 },
  )
  vi.stubEnv(
    'PATH',
    `${folder}:${process.env.PATH}`,
  )
  const letGo = () => rmSync(
    held,
    { force: true },
  )
  onTestFinished(() => {
    letGo()
    vi.unstubAllEnvs()
  })

  return {
    packings: () => existsSync(packings) ? readFileSync(packings).length : 0,
    hold: () => writeFileSync(
      held,
      '',
    ),
    letGo,
  }
}
