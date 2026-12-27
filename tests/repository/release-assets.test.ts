// Runs for: .github, .agents/skills/ship-release, apps/desktop, apps/mobile, apps/server/upgrade, scripts/desktop
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { runInNewContext } from 'node:vm'
import { parse } from 'yaml'
import { expect, onTestFinished, test } from 'vitest'
import { git } from '../setup/upgrade.ts'

const script = resolve('.agents/skills/ship-release/scripts/upload-android.sh')
const fingerprint = '7e7b8692da5cba0126fc43d16676d47c87db1b43de6d7b19532fd8763a58fdbf'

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
      'git',
    ),
    body: 'if [ "$1" = ls-remote ]; then\n  echo remote >> "$REMOTE_CALLS"\n  test "$3" = https://github.com/leonardourci/othrys.git\n  if [ "$REMOTE_MISMATCH" = yes ]; then echo wrong-commit; else PATH="$ORIGINAL_PATH" git rev-parse refs/tags/v0.3.0; fi\nelse PATH="$ORIGINAL_PATH" exec git "$@"; fi',
  })
  command({
    path: join(
      bin,
      'gh-axi',
    ),
    body: 'case "$*" in *"--repo leonardourci/othrys") ;; *) exit 2;; esac\necho "$1 $2 $3" >> "$CALLS"\nif [ "$2" = upload ]; then basename "$4" >> "$CALLS"; cat "$4" > "$UPLOADED"; fi',
  })
  command({
    path: join(
      bin,
      'pnpm',
    ),
    body: 'if [ "$CHANGE_CHECKOUT" = yes ]; then printf "changed" > package.json; fi\nmkdir -p apps/mobile/android/app/build/outputs/apk/debug\nprintf "signed apk" > apps/mobile/android/app/build/outputs/apk/debug/app-debug.apk',
  })
  command({
    path: join(
      sdk,
      'build-tools/36.0.0/apksigner',
    ),
    body: 'if [ "$INVALID_SIGNATURE" = yes ]; then exit 1; fi\ncat "$3" > "$VERIFIED"\nif [ "$REPLACE_APK" = yes ]; then printf "replacement apk" > apps/mobile/android/app/build/outputs/apk/debug/app-debug.apk; fi\necho "Signer #1 certificate SHA-256 digest: $FINGERPRINT"\nif [ "$ADDITIONAL_SIGNER" = yes ]; then echo "Signer #2 certificate SHA-256 digest: another-certificate"; fi',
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

  writeFileSync(
    join(
      directory,
      '.gitignore',
    ),
    'apps/\nverified.apk\nuploaded.apk\ncalls\n',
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
      extraArguments = [],
      certificate = fingerprint,
      invalidSignature = 'no',
      replaceApk = 'no',
      remoteMismatch = 'no',
      additionalSigner = 'no',
      changeCheckout = 'no',
    }: {
      mode: '--upload' | '--dry-run'
      extraArguments?: string[]
      certificate?: string
      invalidSignature?: string
      replaceApk?: string
      remoteMismatch?: string
      additionalSigner?: string
      changeCheckout?: string
    }) {
      return spawnSync(
        'bash',
        [
          script,
          mode,
          ...extraArguments,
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
            ORIGINAL_PATH: process.env.PATH,
            REMOTE_MISMATCH: remoteMismatch,
            ADDITIONAL_SIGNER: additionalSigner,
            CHANGE_CHECKOUT: changeCheckout,
            REMOTE_CALLS: join(
              directory,
              '.git/remote-calls',
            ),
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
    expect(result.status).toBe(0)
    expect(readFileSync(
      release.calls,
      'utf8',
    )).toBe('release view v0.3.0\nrelease upload v0.3.0\nOthrys-0.3.0-android.apk\n')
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
      join(
        release.directory,
        'verified.apk',
      ),
      'utf8',
    )).toBe('signed apk')
    expect(existsSync(join(
      release.directory,
      '.git/remote-calls',
    ))).toBe(false)
    expect(readFileSync(
      release.calls,
      'utf8',
    )).toBe('')
  },
)

test(
  'Android release rejects conflicting upload and dry-run arguments',
  () => {
    const release = fixture()
    const result = release.run({
      mode: '--upload',
      extraArguments: ['--dry-run'],
    })
    expect(result.status).not.toBe(0)
    expect(result.stderr).toContain('Usage:')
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
    writeFileSync(
      join(
        release.directory,
        '.git/index',
      ),
      'corrupt index',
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
        'apps/mobile/android/app/build/outputs/apk/debug/app-debug.apk',
      ),
      'utf8',
    )).toBe('replacement apk')
  },
)

test(
  'Android release refuses a local tag that differs from the published tag',
  () => {
    const release = fixture()
    const result = release.run({
      mode: '--upload',
      remoteMismatch: 'yes',
    })
    expect(result.status).not.toBe(0)
    expect(readFileSync(
      release.calls,
      'utf8',
    )).toBe('')
  },
)

test(
  'Android release refuses an APK with an additional signer',
  () => {
    const release = fixture()
    const result = release.run({
      mode: '--upload',
      additionalSigner: 'yes',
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
  'Android release refuses upload when the checkout changes during the build',
  () => {
    const release = fixture()
    const result = release.run({
      mode: '--upload',
      changeCheckout: 'yes',
    })
    expect(result.status).not.toBe(0)
    expect(readFileSync(
      release.calls,
      'utf8',
    )).toBe('release view v0.3.0\n')
  },
)

test(
  'release downloads can be built by hand but only a tag push can publish them',
  () => {
    const workflow = parse(readFileSync(
      '.github/workflows/release.yml',
      'utf8',
    ))
    const publish = workflow.jobs.release
    const condition = publish.if?.replace(
      /^\$\{\{\s*|\s*\}\}$/g,
      '',
    ) ?? 'true'
    const allowed = ({
      event,
      ref,
      deleted = false,
    }: {
      event: string
      ref: string
      deleted?: boolean
    }) => runInNewContext(
      condition,
      {
        github: {
          event_name: event,
          ref,
          event: { deleted },
        },
        // eslint-disable-next-line othrys/object-params -- GitHub expressions use positional arguments.
        startsWith: (
          value: string,
          prefix: string,
        ) => value.startsWith(prefix),
      },
    )

    const candidateCheck = workflow.jobs.check.steps.find((step: { name?: string }) => step.name === 'Check the candidate commit')
    expect(candidateCheck.if).toBe("github.event_name == 'workflow_dispatch'")

    for (const name of [
      'mac',
      'linux',
      'downloads',
      'release',
    ]) {
      const checkout = workflow.jobs[name].steps.find((step: { uses?: string }) => step.uses === 'actions/checkout@v4')
      expect(checkout.with.ref).toBe('${{ needs.check.outputs.commit }}')
    }

    const server = workflow.jobs.server
    expect(server.with.ref).toBe('${{ needs.check.outputs.commit }}')
    expect(server.with['release-version']).toBe('${{ needs.check.outputs.version }}')

    for (const name of [
      'build',
      'hook-program',
      'rust-program',
    ]) {
      const nested = parse(readFileSync(
        `.github/workflows/${name}.yml`,
        'utf8',
      ))

      for (const job of Object.values(nested.jobs) as {
        uses?: string
        with?: { ref?: string }
        steps?: {
          uses?: string
          with?: { ref?: string }
        }[]
      }[]) {
        if (job.uses) {
          expect(job.with?.ref).toBe('${{ inputs.ref }}')
        }

        for (const step of job.steps ?? []) {
          if (step.uses === 'actions/checkout@v4') {
            expect(step.with?.ref).toBe('${{ inputs.ref || github.sha }}')
          }
        }
      }
    }

    expect(workflow.on.workflow_dispatch.inputs.commit.required).toBe(true)
    expect(workflow.on.workflow_dispatch.inputs.version.required).toBe(true)
    expect(allowed({
      event: 'workflow_dispatch',
      ref: 'refs/heads/main',
    })).toBe(false)
    expect(allowed({
      event: 'workflow_dispatch',
      ref: 'refs/tags/v0.6.0',
    })).toBe(false)
    expect(allowed({
      event: 'push',
      ref: 'refs/heads/main',
    })).toBe(false)
    expect(allowed({
      event: 'push',
      ref: 'refs/tags/v0.6.0',
      deleted: true,
    })).toBe(false)
    expect(allowed({
      event: 'push',
      ref: 'refs/tags/v0.6.0',
    })).toBe(true)
    expect(workflow.permissions.contents).toBe('read')
    expect(publish.permissions.contents).toBe('write')

    for (const [
      name,
      job,
    ] of Object.entries(workflow.jobs) as [string, {
        permissions?: { contents?: string }
        steps?: { run?: string }[]
      }][]) {
      if (name !== 'release') {
        expect(job.permissions?.contents ?? workflow.permissions.contents).toBe('read')
        expect(job.steps?.some(step => /gh release (create|upload)/.test(step.run ?? '')) ?? false).toBe(false)
      }
    }

    expect(publish.needs).toContain('downloads')
    const prepared = workflow.jobs.downloads.steps.find((step: { uses?: string }) => step.uses === 'actions/upload-artifact@v4')
    expect(prepared.with.name).toBe('release-downloads')
    expect(prepared.with['retention-days']).toBeLessThanOrEqual(7)
    const downloaded = publish.steps.find((step: { uses?: string }) => step.uses === 'actions/download-artifact@v4')
    expect(downloaded.with.name).toBe(prepared.with.name)
  },
)
