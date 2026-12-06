import { createHash } from 'node:crypto'
import { expect, test } from 'vitest'
import { rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { startOthrys } from './setup/othrys.ts'
import { androidVersionCode } from '#shell-scripts/android-version.ts'
import { publishAndroidUpdate } from '#shell-scripts/refresh-android.ts'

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
    expect(androidVersionCode({ label: 'v0.2.1-canary.10' })).toBeGreaterThan(androidVersionCode({ label: 'v0.2.1-canary.9' }))
    expect(androidVersionCode({ label: 'v0.2.1' })).toBeGreaterThan(androidVersionCode({ label: 'v0.2.1-canary.9998' }))
    expect(androidVersionCode({ label: 'v0.2.2-canary.0' })).toBeGreaterThan(androidVersionCode({ label: 'v0.2.1' }))
    expect(androidVersionCode({ label: 'v0.3.0' })).toBeGreaterThan(androidVersionCode({ label: 'v0.2.99' }))
    expect(() => androidVersionCode({ label: 'v0.2.1-canary.9999' })).toThrow()
    expect(() => androidVersionCode({ label: 'v0.100.0' })).toThrow()
    expect(() => androidVersionCode({ label: 'v99.0.0' })).toThrow()
  },
)
