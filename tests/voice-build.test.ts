import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { bundleVoice } from '#voice-scripts/bundle.ts'

test(
  'the built voice program is included as an executable, and a source-only build works without it',
  () => {
    const root = join(
      process.env.TMPDIR!,
      'voice-build',
    )
    const out = join(
      root,
      'dist',
    )
    mkdirSync(
      out,
      { recursive: true },
    )
    expect(bundleVoice({
      root,
      out,
    })).toBe(false)
    expect(existsSync(join(
      out,
      'voice-server',
    ))).toBe(false)
    const name = process.platform === 'win32' ? 'othrys-voice-server.exe' : 'othrys-voice-server'
    const release = join(
      root,
      'voice-server',
      'target',
      'release',
    )
    mkdirSync(
      release,
      { recursive: true },
    )
    writeFileSync(
      join(
        release,
        name,
      ),
      'fixture-native-program',
    )
    chmodSync(
      join(
        release,
        name,
      ),
      0o755,
    )
    bundleVoice({
      root,
      out,
    })
    const destination = join(
      out,
      'voice-server',
      name,
    )
    expect(existsSync(destination)).toBe(true)
    expect(readFileSync(
      destination,
      'utf8',
    )).toBe('fixture-native-program')

    if (process.platform !== 'win32') {
      expect(statSync(destination).mode & 0o111).toBe(0o111)
    }
  },
)
