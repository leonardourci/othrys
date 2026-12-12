import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { expect, test } from 'vitest'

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
        'scripts/voice/assets.ts',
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
  'canary packaging binds native bytes and artifact names to the full source commit',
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
    const result = spawnSync(
      process.execPath,
      [
        '--conditions=source',
        'scripts/voice/assets.ts',
        'canary',
        directory,
        '0.3.0',
        binary,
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
    const commit = execFileSync(
      'git',
      [
        'rev-parse',
        'HEAD',
      ],
      { encoding: 'utf8' },
    ).trim()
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
    )).toBe(`artifact=othrys-voice-${commit}-${process.platform}-${process.arch}\nfile=${manifest.asset.file}\nmanifest=voice-program.json\n`)
  },
)
