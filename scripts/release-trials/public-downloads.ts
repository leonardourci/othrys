import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const root = process.env.RUNNER_TEMP

if (process.env.GITHUB_ACTIONS !== 'true' || !root) {
  throw new Error('Run on a disposable GitHub runner')
}

const out = join(
  root,
  'public-downloads',
)
mkdirSync(out)
const release = JSON.parse(execFileSync(
  'gh',
  [
    'api',
    'repos/leonardourci/othrys/releases/latest',
  ],
  {
    encoding: 'utf8',
    timeout: 30_000,
  },
))
assert.equal(
  release.tag_name,
  'v0.6.2',
)
assert.equal(
  release.draft,
  false,
)
assert.equal(
  release.prerelease,
  false,
)
const original = readFileSync(
  'expected-release-notes.md',
  'utf8',
)
assert.equal(
  release.body.trim(),
  original.trim(),
)
assert.equal(
  release.assets.length,
  18,
)
assert(!release.assets.some((asset: { name: string }) => asset.name.endsWith('.apk')))
const files = []

for (const asset of release.assets) {
  assert.match(
    asset.name,
    /^[a-zA-Z0-9._-]+$/,
  )
  const file = join(
    out,
    asset.name,
  )
  execFileSync(
    'curl',
    [
      '--fail',
      '--silent',
      '--show-error',
      '--location',
      '--max-time',
      '180',
      '--output',
      file,
      asset.browser_download_url,
    ],
    { timeout: 190_000 },
  )
  const data = readFileSync(file)
  const sha256 = createHash('sha256').update(data)
    .digest('hex')
  assert.equal(
    `sha256:${sha256}`,
    asset.digest,
    asset.name,
  )
  assert.equal(
    data.length,
    asset.size,
    asset.name,
  )
  files.push({
    name: asset.name,
    sha256,
    bytes: data.length,
  })
}

const manifest = JSON.parse(readFileSync(
  join(
    out,
    'othrys-server-v0.6.2.json',
  ),
  'utf8',
))
assert.equal(
  manifest.commit,
  '9d91b9405bbbe5133482296ed0d12e3c7a8be759',
)
assert.equal(
  manifest.sha256,
  files.find(file => file.name === 'othrys-server-v0.6.2.tar.gz')!.sha256,
)
assert.match(
  readFileSync(
    join(
      out,
      'install.sh',
    ),
    'utf8',
  ),
  /^RELEASE=v0\.6\.2$/m,
)

for (const arch of [
  'arm64',
  'x64',
]) {
  const update = JSON.parse(readFileSync(
    join(
      out,
      `Othrys-mac-${arch}.json`,
    ),
    'utf8',
  ))
  assert.equal(
    update.currentRelease,
    '0.6.2',
  )
  const target = update.releases[0].updateTo
  assert.equal(
    target.sha256,
    files.find(file => file.name === `Othrys-mac-${arch}.zip`)!.sha256,
  )
  assert.equal(
    target.size,
    files.find(file => file.name === `Othrys-mac-${arch}.zip`)!.bytes,
  )
}

const receipt = {
  result: 'passed',
  latest: true,
  draft: false,
  prerelease: false,
  notesMatchApprovedBody: true,
  androidUploadFollowsPublicProof: true,
  files,
}
writeFileSync(
  join(
    root,
    'public-downloads.json',
  ),
  JSON.stringify(
    receipt,
    null,
    2,
  ) + '\n',
)
writeFileSync(
  join(
    root,
    'SHA256SUMS',
  ),
  files.map(file => `${file.sha256}  ${file.name}`).join('\n') + '\n',
)
console.log(`Verified all ${files.length} anonymous public downloads, latest status, approved notes and manifests.`)
