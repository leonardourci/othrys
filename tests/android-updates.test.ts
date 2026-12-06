import { androidVersionCode } from '../scripts/shells/android-version.ts'
import { expect, test } from 'vitest'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { startOthrys } from './setup/othrys.ts'

test(
  'Android updates serve only the published APK and never cache the current version',
  async () => {
    const app = await startOthrys({})
    await app.titan()
    const base = `http://127.0.0.1:${app.port()}`
    const endpoint = `${base}/android-update`
    expect((await fetch(endpoint)).status).toBe(404)
    const folder = join(
      process.env.OTHRYS_HOME!,
      'android-update',
    )
    mkdirSync(
      folder,
      { recursive: true },
    )
    const manifest = {
      versionCode: 2010012,
      versionName: '0.2.1-canary.12',
      sha256: 'a'.repeat(64),
      apk: '2010012.apk',
    }
    writeFileSync(
      join(
        folder,
        'latest.json',
      ),
      JSON.stringify(manifest),
    )
    writeFileSync(
      join(
        folder,
        manifest.apk,
      ),
      'apk bytes',
    )
    const response = await fetch(endpoint)
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(await response.json()).toEqual(manifest)
    const apk = await fetch(`${endpoint}/${manifest.apk}`)
    expect(apk.headers.get('content-type')).toBe('application/vnd.android.package-archive')
    expect(await apk.text()).toBe('apk bytes')
    expect((await fetch(`${endpoint}/secret.apk`)).status).toBe(404)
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
    expect(androidVersionCode({ label: 'v0.2.1-canary.10' })).toBeGreaterThan(androidVersionCode({ label: 'v0.2.1-canary.9' }))
    expect(androidVersionCode({ label: 'v0.2.1' })).toBeGreaterThan(androidVersionCode({ label: 'v0.2.1-canary.9998' }))
    expect(androidVersionCode({ label: 'v0.2.2-canary.0' })).toBeGreaterThan(androidVersionCode({ label: 'v0.2.1' }))
    expect(androidVersionCode({ label: 'v0.3.0' })).toBeGreaterThan(androidVersionCode({ label: 'v0.2.99' }))
    expect(() => androidVersionCode({ label: 'v0.2.1-canary.9999' })).toThrow()
    expect(() => androidVersionCode({ label: 'v0.100.0' })).toThrow()
    expect(() => androidVersionCode({ label: 'v99.0.0' })).toThrow()
  },
)
