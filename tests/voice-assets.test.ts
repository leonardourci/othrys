// Runs for: apps/server/cli/version-name.ts, apps/server/programs, apps/server/voice, apps/voice-server, apps/web/src/voice, scripts/voice-server
import { spawnSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { expect, test, vi } from 'vitest'
import { voiceAssetCache } from '#voice/asset-cache.ts'
import { readVoiceAsset } from '#voice/asset-source.ts'

test(
  'release manifest includes each platform executable and its actual size/checksum, refusing incomplete releases',
  () => {
    const directory = join(
      process.env.TMPDIR!,
      'native-assets',
    )
    mkdirSync(directory)
    const version = '0.3.0'
    const run = () => spawnSync(
      process.execPath,
      [
        '--conditions=source',
        'scripts/voice-server/assets.ts',
        'manifest',
        directory,
        version,
      ],
      { encoding: 'utf8' },
    )
    expect(run().status).not.toBe(0)

    const filenames = [
      'othrys-voice-server-0.3.0-macos-arm64',
      'othrys-voice-server-0.3.0-macos-x64',
      'othrys-voice-server-0.3.0-linux-x64',
      'othrys-voice-server-0.3.0-linux-arm64',
      'othrys-voice-server-0.3.0-windows-x64.exe',
    ]

    for (const filename of filenames) {
      writeFileSync(
        join(
          directory,
          filename,
        ),
        filename,
      )
    }

    const result = run()
    expect(result.stderr).toBe('')
    expect(result.status).toBe(0)
    const manifest = JSON.parse(readFileSync(
      join(
        directory,
        `othrys-voice-${version}.json`,
      ),
      'utf8',
    ))
    expect(manifest).toMatchObject({
      v: 1,
      apiVersion: 1,
      version,
    })
    expect(manifest.assets).toHaveLength(5)
    const packagedFilenames = manifest.assets.map((asset: { file: string }) => asset.file)
    expect(packagedFilenames).toEqual(expect.arrayContaining(filenames))

    for (const asset of manifest.assets) {
      const bytes = readFileSync(join(
        directory,
        asset.file,
      ))
      expect(asset.bytes).toBe(bytes.length)
      expect(asset.sha256).toBe(createHash('sha256').update(bytes)
        .digest('hex'))
    }
  },
)

test(
  'canary packaging uses the saved voice fingerprint and producer commit',
  () => {
    const directory = join(
      process.env.TMPDIR!,
      'canary-native-assets',
    )
    const binary = join(
      process.env.TMPDIR!,
      'canary-native-binary',
    )
    const output = join(
      process.env.TMPDIR!,
      'canary-github-output',
    )
    const payload = Buffer.from('native program fixture')
    writeFileSync(
      binary,
      payload,
    )
    const commit = 'a'.repeat(40)
    const fingerprint = 'f'.repeat(64)
    const buildRecord = join(
      process.env.TMPDIR!,
      'voice-build-record',
    )
    mkdirSync(
      buildRecord,
      { recursive: true },
    )
    writeFileSync(
      join(
        buildRecord,
        'version.json',
      ),
      JSON.stringify({
        label: 'v0.3.1-canary.1',
        commit,
        voiceProgram: fingerprint,
      }),
    )
    const result = spawnSync(
      process.execPath,
      [
        '--conditions=source',
        'scripts/voice-server/assets.ts',
        'canary',
        directory,
        '0.3.0',
        binary,
        buildRecord,
      ],
      {
        encoding: 'utf8',
        env: {
          ...process.env,
          GITHUB_OUTPUT: output,
        },
      },
    )
    expect(result.stderr).toBe('')
    expect(result.status).toBe(0)
    const manifest = JSON.parse(readFileSync(
      join(
        directory,
        'voice-program.json',
      ),
      'utf8',
    ))
    expect(manifest).toMatchObject({
      v: 1,
      apiVersion: 1,
      fingerprint,
      commit,
      asset: {
        platform: process.platform,
        architecture: process.arch,
        version: '0.3.0',
        bytes: payload.length,
        sha256: createHash('sha256').update(payload)
          .digest('hex'),
      },
    })
    expect(readFileSync(join(
      directory,
      manifest.asset.file,
    ))).toEqual(payload)
    expect(readFileSync(
      output,
      'utf8',
    )).toBe(`artifact=othrys-voice-${fingerprint}-${process.platform}-${process.arch}\nfile=${manifest.asset.file}\nmanifest=voice-program.json\n`)
  },
)

test(
  'stable program discovery survives API rate limits and stays pinned to its own release',
  async () => {
    const version = {
      label: 'v0.3.0',
      commit: 'a'.repeat(40),
    }
    const manifestUrl = 'https://github.com/leonardourci/othrys/releases/download/v0.3.0/othrys-voice-0.3.0.json'
    const asset = {
      platform: 'linux',
      architecture: 'x64',
      version: '0.3.0',
      file: 'othrys-voice-server-0.3.0-linux-x64',
      bytes: 10,
      sha256: 'a'.repeat(64),
    }
    let manifestVersion = '0.3.0'
    let available = true
    const request = vi.spyOn(
      globalThis,
      'fetch',
    // eslint-disable-next-line othrys/object-params -- Fetch owns this callback signature.
    ).mockImplementation(async input => {
      const url = String(input)

      if (url.startsWith('https://api.github.com/')) {
        return new Response(
          null,
          { status: 403 },
        )
      }

      expect(url).toBe(manifestUrl)

      if (available) {
        return Response.json({
          v: 1,
          apiVersion: 1,
          version: manifestVersion,
          assets: [asset],
        })
      }

      return new Response(
        null,
        { status: 404 },
      )
    })

    try {
      expect(await readVoiceAsset({
        version,
        platform: 'linux',
        architecture: 'x64',
      })).toEqual({
        ...asset,
        url: 'https://github.com/leonardourci/othrys/releases/download/v0.3.0/othrys-voice-server-0.3.0-linux-x64',
      })
      expect(request).toHaveBeenCalledTimes(1)
      available = false
      await expect(readVoiceAsset({
        version,
        platform: 'linux',
        architecture: 'x64',
      })).rejects.toThrow('unavailable for this Othrys release')
      available = true
      manifestVersion = '0.4.0'
      await expect(readVoiceAsset({
        version,
        platform: 'linux',
        architecture: 'x64',
      })).rejects.toThrow('Incompatible voice server manifest')
    } finally {
      request.mockRestore()
    }
  },
)

test(
  'a verified stable program cache is reused only by its own release',
  async () => {
    const payload = Buffer.from('stable native fixture')
    const sha256 = createHash('sha256').update(payload)
      .digest('hex')
    const directory = join(
      process.env.OTHRYS_HOME!,
      'voice/server/linux-x64',
    )
    const binary = join(
      directory,
      sha256,
      process.platform === 'win32' ? 'othrys-voice-server.exe' : 'othrys-voice-server',
    )
    mkdirSync(
      join(
        directory,
        sha256,
      ),
      { recursive: true },
    )
    writeFileSync(
      binary,
      payload,
    )
    writeFileSync(
      join(
        directory,
        'install.json',
      ),
      JSON.stringify({
        v: 1,
        apiVersion: 1,
        platform: 'linux',
        architecture: 'x64',
        version: '0.3.0',
        file: 'othrys-voice-server-0.3.0-linux-x64',
        bytes: payload.length,
        sha256,
      }),
    )
    expect(await voiceAssetCache({
      platform: 'linux',
      architecture: 'x64',
      version: '0.4.0',
    }).installed()).toBeUndefined()
    expect((await voiceAssetCache({
      platform: 'linux',
      architecture: 'x64',
      version: '0.3.0',
    }).installed())?.path).toBe(binary)
  },
)
