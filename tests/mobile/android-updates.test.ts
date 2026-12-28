// Runs for: apps/desktop, apps/mobile, apps/server/cli/version.ts, apps/server/upgrade, scripts/desktop, scripts/mobile
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { expect, test } from 'vitest'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { startOthrys } from '../setup/othrys.ts'
import { androidVersionCode } from '../../scripts/mobile/android-version.ts'
import { publishAndroidUpdate } from '../../scripts/mobile/refresh-android.ts'

test(
  'a trial APK build refuses publication before checking tools or starting a build',
  () => {
    const result = spawnSync(
      process.execPath,
      [
        '--conditions=source',
        'scripts/mobile/build-android.ts',
        '--trial',
        '--publish',
      ],
      {
        encoding: 'utf8',
        env: {
          PATH: '',
          OTHRYS_ANDROID_KEYSTORE: '/nonexistent-debug.keystore',
        },
      },
    )
    expect(result.status).toBe(2)
    expect(result.stdout).toBe('')
    expect(result.stderr).toBe('Usage: pnpm shell:android [--tests] [--trial | --publish]\n')
  },
)

test.each([
  {
    flags: [],
    server: 'https://trial.example/',
    message: 'Usage:',
  },
  {
    flags: ['--trial'],
    server: 'http://trial.example/',
    message: 'OTHRYS_ANDROID_TRIAL_SERVER must be',
  },
  {
    flags: ['--trial'],
    server: 'https://localhost/',
    message: 'OTHRYS_ANDROID_TRIAL_SERVER must be',
  },
  {
    flags: ['--trial'],
    server: 'https://user:password@trial.example/',
    message: 'OTHRYS_ANDROID_TRIAL_SERVER must be',
  },
  {
    flags: ['--trial'],
    server: 'https://trial.example/?secret=made-up',
    message: 'OTHRYS_ANDROID_TRIAL_SERVER must be',
  },
  {
    flags: ['--trial'],
    server: 'https://trial.example/#fragment',
    message: 'OTHRYS_ANDROID_TRIAL_SERVER must be',
  },
  {
    flags: ['--trial'],
    server: 'not-an-address',
    message: 'OTHRYS_ANDROID_TRIAL_SERVER must be',
  },
])(
  'a trial address refuses invalid build input before checking tools: $server with $flags',
  ({
    flags,
    server,
    message,
  }) => {
    const result = spawnSync(
      process.execPath,
      [
        '--conditions=source',
        'scripts/mobile/build-android.ts',
        ...flags,
      ],
      {
        encoding: 'utf8',
        env: {
          PATH: '',
          OTHRYS_ANDROID_TRIAL_SERVER: server,
        },
      },
    )
    expect(result.status).toBe(2)
    expect(result.stdout).toBe('')
    expect(result.stderr).toContain(message)
    expect(result.stderr).not.toContain(server)
  },
)

test(
  'Android updates keep a published download valid when the manifest changes',
  async () => {
    const app = await startOthrys({})
    await app.titan()
    const base = `http://127.0.0.1:${app.port()}`
    const endpoint = `${base}/android-update`
    expect((await fetch(endpoint)).status).toBe(404)
    const home = process.env.OTHRYS_HOME

    if (!home) {
      throw new Error('The test requires a scratch Othrys home')
    }

    const folder = join(
      home,
      'android-update',
    )
    const source = join(
      home,
      'android-build.apk',
    )
    const versionCode = 2010012
    const versionName = '0.2.1-canary.12'
    const original = 'apk bytes'
    const sha256 = createHash('sha256').update(original)
      .digest('hex')
    writeFileSync(
      source,
      original,
    )
    publishAndroidUpdate({
      source,
      versionCode,
      versionName,
    })

    const response = await fetch(endpoint)
    expect(response.headers.get('cache-control')).toBe('no-store')
    const manifest = await response.json()
    expect(manifest).toMatchObject({
      versionCode,
      versionName,
      sha256,
    })

    writeFileSync(
      source,
      'rebuilt apk bytes',
    )
    publishAndroidUpdate({
      source,
      versionCode,
      versionName,
    })
    const rebuilt = await (await fetch(endpoint)).json()
    expect(rebuilt.apk).not.toBe(manifest.apk)

    const apk = await fetch(`${endpoint}/${manifest.apk}`)
    expect(apk.headers.get('content-type')).toBe('application/vnd.android.package-archive')
    expect(await apk.text()).toBe(original)
    expect(await (await fetch(`${endpoint}/${rebuilt.apk}`)).text()).toBe('rebuilt apk bytes')
    rmSync(join(
      folder,
      rebuilt.apk,
    ))
    expect((await fetch(endpoint)).status).toBe(404)
    expect((await fetch(`${endpoint}/${rebuilt.apk}`)).status).toBe(404)
    expect((await fetch(`${endpoint}/secret.apk`)).status).toBe(404)
    expect((await fetch(
      endpoint,
      { method: 'POST' },
    )).status).toBe(405)
    writeFileSync(
      join(
        folder,
        'latest.json',
      ),
      JSON.stringify({
        ...manifest,
        apk: '../settings.json',
      }),
    )
    expect((await fetch(endpoint)).status).toBe(404)
    writeFileSync(
      join(
        folder,
        'latest.json',
      ),
      'null',
    )
    expect((await fetch(endpoint)).status).toBe(404)
  },
)

test(
  'Android version codes order canaries and releases without resetting at a release',
  () => {
    const line = ({
      minor = 2,
      patch = 1,
      merges,
    }: {
      minor?: number
      patch?: number
      merges?: number
    }) => androidVersionCode({
      major: 0,
      minor,
      patch,
      merges,
    })

    expect(line({ merges: 10 })).toBeGreaterThan(line({ merges: 9 }))
    expect(line({})).toBeGreaterThan(line({ merges: 9998 }))
    expect(line({
      patch: 2,
      merges: 0,
    })).toBeGreaterThan(line({}))
    expect(line({
      minor: 3,
      patch: 0,
    })).toBeGreaterThan(line({ patch: 99 }))
    expect(() => line({ merges: 9999 })).toThrow()
    expect(() => line({ minor: 100 })).toThrow()
    expect(() => androidVersionCode({
      major: 99,
      minor: 0,
      patch: 0,
    })).toThrow()
  },
)

test.each([
  {
    lacks: 'signing key',
    tools: {
      sdk: true,
      java: '21.0.1',
    },
    reason: 'Android signing key is missing. Restore the original keystore before building.',
  },
  {
    lacks: 'SDK',
    tools: {
      key: true,
      java: '21.0.1',
    },
    reason: 'The Android SDK was not found. Set ANDROID_HOME, or put sdk.dir in apps/mobile/android/local.properties.',
  },
  {
    lacks: 'Java',
    tools: {
      key: true,
      sdk: true,
    },
    reason: 'The phone app needs Java 21, but java does not run. Set JAVA_HOME to a JDK 21.',
  },
  {
    lacks: 'a new enough Java',
    tools: {
      key: true,
      sdk: true,
      java: '17.0.9',
    },
    reason: 'The phone app needs Java 21, but java is version 17. Set JAVA_HOME to a JDK 21.',
  },
])(
  'a phone app build without its $lacks says so in one line and starts nothing',
  ({
    lacks,
    tools,
    reason,
  }) => {
    const folder = join(
      process.env.TMPDIR!,
      `android-tools-${lacks.replaceAll(
        ' ',
        '-',
      )}`,
    )
    const bin = join(
      folder,
      'bin',
    )
    const keystore = join(
      folder,
      'debug.keystore',
    )
    mkdirSync(
      bin,
      { recursive: true },
    )

    if (tools.key) {
      writeFileSync(
        keystore,
        '',
      )
    }

    if (tools.java) {
      writeFileSync(
        join(
          bin,
          'java',
        ),
        `#!/bin/sh\necho 'openjdk version "${tools.java}"' >&2\n`,
        { mode: 0o755 },
      )
    }

    const build = spawnSync(
      process.execPath,
      [
        '--conditions=source',
        join(
          import.meta.dirname,
          '../../scripts/mobile/build-android.ts',
        ),
      ],
      {
        cwd: folder,
        env: {
          PATH: bin,
          OTHRYS_ANDROID_KEYSTORE: keystore,
          ANDROID_HOME: tools.sdk ? folder : '',
        },
        encoding: 'utf8',
      },
    )
    expect(build.status).toBe(1)
    expect(build.stdout + build.stderr).toBe(`${reason}\n`)
  },
)
