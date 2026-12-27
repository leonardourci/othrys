import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const [
  directory,
  commit,
  version,
  ...extra
] = process.argv.slice(2)
const output = process.env.RUNNER_TEMP
const COMMAND_MS = 180_000

if (process.env.GITHUB_ACTIONS !== 'true' || process.platform !== 'darwin' || !output || !directory || !commit || !/^[0-9a-f]{40}$/.test(commit) || !version || !/^\d+\.\d+\.\d+$/.test(version) || extra.length) {
  console.error('Usage: inspect-mac.ts <downloads> <full-sha> <version>, on a disposable Mac GitHub runner')
  process.exit(2)
}

const expectedDigests = JSON.parse(process.env.EXPECTED_DMG_DIGESTS ?? '{}') as Record<string, string>
const run = ({
  command,
  args,
}: {
  command: string
  args: string[]
}) => execFileSync(
  command,
  args,
  {
    encoding: 'utf8',
    timeout: COMMAND_MS,
    stdio: [
      'ignore',
      'pipe',
      'pipe',
    ],
  },
)
const receipts: object[] = []

for (const arch of [
  'arm64',
  'x64',
]) {
  const name = `Othrys-${version}-mac-${arch}.dmg`
  const path = resolve(
    directory,
    name,
  )
  const checksum = createHash('sha256')

  for await (const bytes of createReadStream(path)) {
    checksum.update(bytes)
  }

  const sha256 = checksum.digest('hex')
  assert.equal(
    sha256,
    expectedDigests[name],
    `The Mac and Linux inspection copies of ${name} must match`,
  )
  const mount = join(
    output,
    `inspect-dmg-${arch}`,
  )
  mkdirSync(mount)
  run({
    command: 'hdiutil',
    args: [
      'attach',
      path,
      '-readonly',
      '-nobrowse',
      '-mountpoint',
      mount,
    ],
  })

  try {
    const app = join(
      mount,
      'Othrys.app',
    )
    const plist = join(
      app,
      'Contents/Info.plist',
    )
    const shortVersion = run({
      command: 'plutil',
      args: [
        '-extract',
        'CFBundleShortVersionString',
        'raw',
        '-o',
        '-',
        plist,
      ],
    }).trim()
    const bundleVersion = run({
      command: 'plutil',
      args: [
        '-extract',
        'CFBundleVersion',
        'raw',
        '-o',
        '-',
        plist,
      ],
    }).trim()
    assert.equal(
      shortVersion,
      version,
    )
    assert.equal(
      bundleVersion,
      version,
    )
    const application = JSON.parse(readFileSync(
      join(
        app,
        'Contents/Resources/app/package.json',
      ),
      'utf8',
    )) as { version: string }
    const server = JSON.parse(readFileSync(
      join(
        app,
        'Contents/Resources/app/server/package.json',
      ),
      'utf8',
    )) as { version: string }
    const build = JSON.parse(readFileSync(
      join(
        app,
        'Contents/Resources/app/server/dist/version.json',
      ),
      'utf8',
    )) as {
      label: string
      commit: string
    }
    assert.equal(
      application.version,
      version,
    )
    assert.equal(
      server.version,
      version,
    )
    assert.deepEqual(
      build,
      {
        label: `v${version}`,
        commit,
      },
    )
    run({
      command: 'codesign',
      args: [
        '--verify',
        '--deep',
        '--strict',
        app,
      ],
    })
    const signature = execFileSync(
      'codesign',
      [
        '--display',
        '--requirements',
        '-',
        app,
      ],
      {
        encoding: 'utf8',
        timeout: COMMAND_MS,
        stdio: [
          'ignore',
          'pipe',
          'pipe',
        ],
      },
    )
    assert(signature.includes('designated => identifier "app.othrys.desktop"'))
    receipts.push({
      name,
      sha256,
      shortVersion,
      bundleVersion,
      applicationVersion: application.version,
      serverVersion: server.version,
      build,
      signatureVerified: true,
      designatedIdentifier: 'app.othrys.desktop',
    })
  } finally {
    run({
      command: 'hdiutil',
      args: [
        'detach',
        mount,
      ],
    })
  }
}

writeFileSync(
  join(
    output,
    'mac-dmg-inspection.json',
  ),
  JSON.stringify(
    {
      result: 'passed',
      candidate: commit,
      version,
      apps: receipts,
    },
    null,
    2,
  ) + '\n',
)
console.log(`Verified both DMGs: version ${version}, frozen server commit, SHA-256 and stable signing requirement.`)
