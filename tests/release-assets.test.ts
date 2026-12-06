import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { expect, onTestFinished, test } from 'vitest'
import { git } from './setup/upgrade.ts'

const script = resolve('.agents/skills/ship-release/scripts/upload-android.sh')
const fingerprint = createHash('sha256').update('original certificate')
  .digest('hex')

function fixture() {
  const directory = mkdtempSync(join(
    tmpdir(),
    'othrys-release-',
  ))
  onTestFinished(() => rmSync(
    directory,
    {
      recursive: true,
      force: true,
    },
  ))
  const bin = join(
    directory,
    'bin',
  )
  const sdk = join(
    directory,
    'sdk',
  )
  const java = join(
    directory,
    'java',
  )
  const calls = join(
    directory,
    'calls',
  )

  function command({
    path,
    body,
  }: {
    path: string
    body: string
  }) {
    mkdirSync(
      dirname(path),
      { recursive: true },
    )
    writeFileSync(
      path,
      `#!/bin/sh\nset -eu\n${body}\n`,
      { mode: 0o755 },
    )
  }

  command({
    path: join(
      bin,
      'uname',
    ),
    body: 'echo Darwin',
  })
  command({
    path: join(
      bin,
      'gh-axi',
    ),
    body: 'echo "$1 $2 $3" >> "$CALLS"\nif [ "$2" = upload ]; then cat "$4" > "$UPLOADED"; fi',
  })
  command({
    path: join(
      bin,
      'pnpm',
    ),
    body: 'mkdir -p shells/mobile/android/app/build/outputs/apk/debug\nprintf "signed apk" > shells/mobile/android/app/build/outputs/apk/debug/app-debug.apk',
  })
  command({
    path: join(
      java,
      'bin/keytool',
    ),
    body: 'printf "original certificate"',
  })
  command({
    path: join(
      sdk,
      'build-tools/36.0.0/apksigner',
    ),
    body: 'if [ "$INVALID_SIGNATURE" = yes ]; then exit 1; fi\ncat "$3" > "$VERIFIED"\nif [ "$REPLACE_APK" = yes ]; then printf "replacement apk" > shells/mobile/android/app/build/outputs/apk/debug/app-debug.apk; fi\necho "Signer #1 certificate SHA-256 digest: $FINGERPRINT"' ,
  })
  mkdirSync(join(
    directory,
    '.android',
  ))
  writeFileSync(
    join(
      directory,
      '.android/debug.keystore',
    ),
    'original key',
  )
  writeFileSync(
    join(
      directory,
      'package.json',
    ),
    '{"version":"0.3.0"}',
  )
  writeFileSync(
    calls,
    '',
  )

  git({
    cwd: directory,
    args: [
      'init',
      '-q',
    ],
  })
  git({
    cwd: directory,
    args: [
      'add',
      '.',
    ],
  })
  git({
    cwd: directory,
    args: [
      'commit',
      '-qm',
      'Release fixture',
    ],
  })
  git({
    cwd: directory,
    args: [
      'tag',
      'v0.3.0',
    ],
  })

  return {
    directory,
    calls,
    run({
      mode,
      certificate = fingerprint,
      invalidSignature = 'no',
      replaceApk = 'no',
    }: {
      mode: '--upload' | '--dry-run'
      certificate?: string
      invalidSignature?: string
      replaceApk?: string
    }) {
      return spawnSync(
        'bash',
        [
          script,
          mode,
        ],
        {
          cwd: directory,
          encoding: 'utf8',
          env: {
            ...process.env,
            HOME: directory,
            JAVA_HOME: java,
            ANDROID_HOME: sdk,
            PATH: `${bin}:${process.env.PATH}`,
            CALLS: calls,
            FINGERPRINT: certificate,
            INVALID_SIGNATURE: invalidSignature,
            REPLACE_APK: replaceApk,
            UPLOADED: join(
              directory,
              'uploaded.apk',
            ),
            VERIFIED: join(
              directory,
              'verified.apk',
            ),
          },
        },
      )
    },
  }
}

test(
  'Android release upload builds and uploads the APK only after its certificate matches',
  () => {
    const release = fixture()
    const result = release.run({ mode: '--upload' })
    expect(result.stderr).toBe('')
    expect(result.status).toBe(0)
    expect(readFileSync(
      release.calls,
      'utf8',
    )).toBe('release view v0.3.0\nrelease upload v0.3.0\n')
    expect(readFileSync(
      join(
        release.directory,
        'uploaded.apk',
      ),
      'utf8',
    )).toBe('signed apk')
  },
)

test(
  'Android release dry run builds and verifies without contacting GitHub',
  () => {
    const release = fixture()
    const result = release.run({ mode: '--dry-run' })
    expect(result.status).toBe(0)
    expect(result.stdout).toContain('Dry run: built and verified the APK; no upload.')
    expect(readFileSync(
      release.calls,
      'utf8',
    )).toBe('')
  },
)

test(
  'Android release refuses an APK signed with a different key',
  () => {
    const release = fixture()
    const result = release.run({
      mode: '--upload',
      certificate: 'different certificate',
    })
    expect(result.status).not.toBe(0)
    expect(result.stderr).toContain('APK signing certificate does not match')
    expect(readFileSync(
      release.calls,
      'utf8',
    )).toBe('release view v0.3.0\n')
  },
)

test(
  'Android release refuses an invalid APK signature',
  () => {
    const release = fixture()
    const result = release.run({
      mode: '--upload',
      invalidSignature: 'yes',
    })
    expect(result.status).not.toBe(0)
    expect(readFileSync(
      release.calls,
      'utf8',
    )).toBe('release view v0.3.0\n')
  },
)

test(
  'Android release refuses upload when Git cannot verify the checkout',
  () => {
    const release = fixture()
    rmSync(
      join(
        release.directory,
        '.git',
      ),
      { recursive: true },
    )
    const result = release.run({ mode: '--upload' })
    expect(result.status).not.toBe(0)
    expect(readFileSync(
      release.calls,
      'utf8',
    )).toBe('')
  },
)

test(
  'Android release refuses upload from a dirty checkout',
  () => {
    const release = fixture()
    writeFileSync(
      join(
        release.directory,
        'package.json',
      ),
      '{"version":"0.3.0","dirty":true}',
    )
    const result = release.run({ mode: '--upload' })
    expect(result.status).not.toBe(0)
    expect(readFileSync(
      release.calls,
      'utf8',
    )).toBe('')
  },
)

test(
  'Android release refuses upload from a commit beyond the release tag',
  () => {
    const release = fixture()
    git({
      cwd: release.directory,
      args: [
        'commit',
        '--allow-empty',
        '-qm',
        'Beyond release',
      ],
    })
    const result = release.run({ mode: '--upload' })
    expect(result.status).not.toBe(0)
    expect(readFileSync(
      release.calls,
      'utf8',
    )).toBe('')
  },
)

test(
  'Android release uploads the verified bytes when another build replaces Gradle output',
  () => {
    const release = fixture()
    const result = release.run({
      mode: '--upload',
      replaceApk: 'yes',
    })
    expect(result.status).toBe(0)
    expect(readFileSync(
      join(
        release.directory,
        'verified.apk',
      ),
      'utf8',
    )).toBe('signed apk')
    expect(readFileSync(
      join(
        release.directory,
        'uploaded.apk',
      ),
      'utf8',
    )).toBe('signed apk')
    expect(readFileSync(
      join(
        release.directory,
        'shells/mobile/android/app/build/outputs/apk/debug/app-debug.apk',
      ),
      'utf8',
    )).toBe('replacement apk')
  },
)
