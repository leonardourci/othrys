import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync, openSync, readSync, closeSync } from 'node:fs'
import { join, resolve } from 'node:path'

const [
  directory,
  source,
  commit,
  version,
  ...extra
] = process.argv.slice(2)
const COMMAND_MS = 120_000
const PREFIX_BYTES = 8 * 1024 * 1024
const MAX_SQUASH_CANDIDATES = 32
const output = process.env.RUNNER_TEMP

if (process.env.GITHUB_ACTIONS !== 'true' || process.platform !== 'linux' || !output || !directory || !source || !commit || !/^[0-9a-f]{40}$/.test(commit) || !version || !/^\d+\.\d+\.\d+$/.test(version) || extra.length) {
  console.error('Usage: inspect-downloads.ts <downloads> <candidate-source> <full-sha> <version>, on a disposable Linux GitHub runner')
  process.exit(2)
}

const downloads = resolve(directory)
const receipt = join(
  output,
  'release-inspection',
)
mkdirSync(
  receipt,
  { recursive: true },
)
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
    maxBuffer: 8 * 1024 * 1024,
  },
)
const json = ({ text }: { text: string }) => JSON.parse(text) as Record<string, unknown>
const file = ({ name }: { name: string }) => join(
  downloads,
  name,
)
const read = ({ name }: { name: string }) => readFileSync(
  file({ name }),
  'utf8',
)
const inventory: {
  name: string
  bytes: number
  sha256: string
}[] = []

for (const name of readdirSync(downloads).sort()) {
  const path = file({ name })
  assert(
    statSync(path).isFile(),
    `Unexpected download folder: ${name}`,
  )
  const checksum = createHash('sha256')

  for await (const bytes of createReadStream(path)) {
    checksum.update(bytes)
  }

  inventory.push({
    name,
    bytes: statSync(path).size,
    sha256: checksum.digest('hex'),
  })
}

const digest = ({ name }: { name: string }) => {
  const found = inventory.find(entry => entry.name === name)
  assert(
    found && found.bytes > 0,
    `Missing or empty download: ${name}`,
  )

  return found
}

assert.equal(
  inventory.filter(({ name }) => name.endsWith('.apk')).length,
  0,
  'Android is outside this dry run',
)
assert.equal(
  JSON.parse(readFileSync(
    join(
      source,
      'package.json',
    ),
    'utf8',
  )).version,
  version,
)
const expectedInstaller = readFileSync(
  join(
    source,
    'install.sh',
  ),
  'utf8',
).replace(
  '\nRELEASE=\n',
  `\nRELEASE=v${version}\n`,
)
assert.equal(
  read({ name: 'install.sh' }),
  expectedInstaller,
)
const serverName = `othrys-server-v${version}.tar.gz`
const serverManifest = json({ text: read({ name: `othrys-server-v${version}.json` }) })
assert.equal(
  serverManifest.commit,
  commit,
)
assert.equal(
  serverManifest.sha256,
  digest({ name: serverName }).sha256,
)
const buildVersion = json({
  text: run({
    command: 'tar',
    args: [
      '-xzOf',
      file({ name: serverName }),
      'dist/version.json',
    ],
  }),
})
assert.equal(
  buildVersion.commit,
  commit,
)
assert.equal(
  buildVersion.label,
  `v${version}`,
)
const serverPaths = run({
  command: 'tar',
  args: [
    '-tzf',
    file({ name: serverName }),
  ],
}).split('\n')
assert(serverPaths.includes('dist/cli/othrys.js'))
assert(
  serverPaths.includes('dist/upgrade/artifacts.js'),
  'The server must carry its upgrade helper',
)
const sourceNotes = readFileSync(
  join(
    source,
    `changelog/${version}.md`,
  ),
  'utf8',
)
assert(sourceNotes.startsWith(`# Othrys ${version}: `))
assert(!sourceNotes.includes('{title}') && !sourceNotes.includes('{text}'))
const publishedNotes = read({ name: 'release-notes.md' })
assert(
  publishedNotes.startsWith(sourceNotes.split('\n').slice(1)
    .join('\n')),
  'Published notes must retain the complete approved release body',
)
assert(publishedNotes.includes('### Downloads'))
const baseUrl = `https://github.com/leonardourci/othrys/releases/download/v${version}`
const versions: Record<string, unknown> = {
  server: buildVersion,
  mac: {},
  linux: {},
}
const mac = versions.mac as Record<string, unknown>
const linux = versions.linux as Record<string, unknown>

for (const arch of [
  'arm64',
  'x64',
]) {
  const zipName = `Othrys-mac-${arch}.zip`
  const zip = digest({ name: zipName })
  digest({ name: `Othrys-${version}-mac-${arch}.dmg` })
  const manifest = JSON.parse(read({ name: `Othrys-mac-${arch}.json` })) as {
    currentRelease: string
    releases: {
      version: string
      updateTo: {
        version: string
        url: string
        sha256: string
        size: number
      }
    }[]
  }
  assert.equal(
    manifest.currentRelease,
    version,
  )
  assert.equal(
    manifest.releases.length,
    1,
  )
  const [release] = manifest.releases
  assert(release)
  assert.equal(
    release.version,
    version,
  )
  assert.equal(
    release.updateTo.version,
    version,
  )
  assert.equal(
    release.updateTo.url,
    `${baseUrl}/${zipName}`,
  )
  assert.equal(
    release.updateTo.sha256,
    zip.sha256,
  )
  assert.equal(
    release.updateTo.size,
    zip.bytes,
  )
  const inZip = ({ path }: { path: string }) => run({
    command: 'unzip',
    args: [
      '-p',
      file({ name: zipName }),
      `Othrys.app/Contents/${path}`,
    ],
  })
  const app = json({ text: inZip({ path: 'Resources/app/package.json' }) })
  const server = json({ text: inZip({ path: 'Resources/app/server/package.json' }) })
  const built = json({ text: inZip({ path: 'Resources/app/server/dist/version.json' }) })
  const plist = inZip({ path: 'Info.plist' })
  assert.equal(
    app.version,
    version,
  )
  assert.equal(
    server.version,
    version,
  )
  assert.deepEqual(
    built,
    buildVersion,
  )
  assert(new RegExp(`<key>CFBundleShortVersionString</key>\\s*<string>${version.replaceAll(
    '.',
    '\\.',
  )}<`).test(plist))
  mac[arch] = {
    manifest,
    appVersion: app.version,
    serverVersion: server.version,
    build: built,
  }
  const debName = `Othrys-${version}-linux-${arch}.deb`
  digest({ name: debName })
  const deb = file({ name: debName })
  const debVersion = run({
    command: 'dpkg-deb',
    args: [
      '--field',
      deb,
      'Version',
    ],
  }).trim()
  const debArchitecture = run({
    command: 'dpkg-deb',
    args: [
      '--field',
      deb,
      'Architecture',
    ],
  }).trim()
  assert.equal(
    debVersion,
    version,
  )
  assert.equal(
    debArchitecture,
    arch === 'x64' ? 'amd64' : 'arm64',
  )
  const unpacked = join(
    output,
    `inspect-deb-${arch}`,
  )
  run({
    command: 'dpkg-deb',
    args: [
      '--extract',
      deb,
      unpacked,
    ],
  })
  const debApp = json({
    text: readFileSync(
      join(
        unpacked,
        'opt/othrys/resources/app/package.json',
      ),
      'utf8',
    ),
  })
  const debBuild = json({
    text: readFileSync(
      join(
        unpacked,
        'opt/othrys/resources/app/server/dist/version.json',
      ),
      'utf8',
    ),
  })
  assert.equal(
    debApp.version,
    version,
  )
  assert.deepEqual(
    debBuild,
    buildVersion,
  )
  const imageName = `Othrys-${version}-linux-${arch}.AppImage`
  const image = file({ name: imageName })
  digest({ name: imageName })
  const prefix = Buffer.alloc(PREFIX_BYTES)
  const handle = openSync(
    image,
    'r',
  )
  let length: number

  try {
    length = readSync(
      handle,
      prefix,
      0,
      prefix.length,
      0,
    )
  } finally {
    closeSync(handle)
  }

  let offset = -1
  let candidates = 0

  for (let at = prefix.indexOf('hsqs'); at >= 0 && at < length && candidates < MAX_SQUASH_CANDIDATES; at = prefix.indexOf(
    'hsqs',
    at + 1,
  )) {
    candidates++
    const valid = spawnSync(
      'unsquashfs',
      [
        '-s',
        '-o',
        String(at),
        image,
      ],
      {
        timeout: COMMAND_MS,
        stdio: 'ignore',
      },
    )

    if (valid.status === 0) {
      offset = at
      break
    }
  }

  assert(
    offset >= 0,
    `Cannot locate the SquashFS payload in ${imageName}`,
  )
  const inImage = ({ path }: { path: string }) => run({
    command: 'unsquashfs',
    args: [
      '-cat',
      '-o',
      String(offset),
      image,
      path,
    ],
  })
  const imageApp = json({ text: inImage({ path: 'resources/app/package.json' }) })
  const imageBuild = json({ text: inImage({ path: 'resources/app/server/dist/version.json' }) })
  assert.equal(
    imageApp.version,
    version,
  )
  assert.deepEqual(
    imageBuild,
    buildVersion,
  )
  linux[arch] = {
    debVersion,
    debArchitecture,
    appVersion: debApp.version,
    appImageVersion: imageApp.version,
    build: debBuild,
  }

  for (const suffix of [
    `mac-${arch}.dmg`,
    `linux-${arch}.deb`,
    `linux-${arch}.AppImage`,
  ]) {
    assert(publishedNotes.includes(`${baseUrl}/Othrys-${version}-${suffix}`))
  }
}

writeFileSync(
  join(
    receipt,
    'SHA256SUMS',
  ),
  inventory.map(({
    name,
    sha256,
  }) => `${sha256}  ${name}`).join('\n') + '\n',
)
writeFileSync(
  join(
    receipt,
    'release-notes.md',
  ),
  publishedNotes,
)
writeFileSync(
  join(
    receipt,
    'install.sh',
  ),
  read({ name: 'install.sh' }),
)
writeFileSync(
  join(
    receipt,
    'inspection.json',
  ),
  JSON.stringify(
    {
      result: 'passed',
      candidate: commit,
      version,
      sourcePackageVersion: version,
      installerPin: `v${version}`,
      notesMatchSource: true,
      androidIncluded: false,
      serverManifest,
      versions,
      files: inventory,
    },
    null,
    2,
  ) + '\n',
)

if (process.env.GITHUB_OUTPUT) {
  writeFileSync(
    process.env.GITHUB_OUTPUT,
    'dmgDigests=' + JSON.stringify(Object.fromEntries(inventory.filter(({ name }) => name.endsWith('.dmg')).map(({
      name,
      sha256,
    }) => [
      name,
      sha256,
    ]))) + '\n',
    { flag: 'a' },
  )
}

console.log(`Verified ${inventory.length} release downloads: version ${version}, frozen commit, pinned installer, approved notes and SHA-256 digests.`)
