// Runs for: apps/server/cli/version-name.ts, apps/server/cli/voice-inputs.ts, apps/server/programs, apps/server/voice, apps/voice-server, apps/web/src/voice, scripts/voice-server
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { expect, test } from 'vitest'
import { buildVersion, readBuildVersion, writeBuildVersion } from '#cli/version.ts'
import { git } from '../setup/upgrade.ts'

const inputs = {
  'apps/voice-server/src/main.rs': 'fn main() {}\n',
  'apps/voice-server/Cargo.toml': '[package]\nname = "voice-test"\n',
  'apps/voice-server/Cargo.lock': 'version = 4\n',
  'scripts/voice-server/build.ts': 'build()\n',
  'apps/server/voice/protocol.ts': 'export const VOICE_API_VERSION = 1\n',
  'apps/server/cli/voice-inputs.ts': 'fingerprint()\n',
  '.github/workflows/voice-programs.yml': 'name: Voice programs\n',
}

function repository() {
  const root = mkdtempSync(join(
    process.env.OTHRYS_HOME!,
    'voice-inputs-',
  ))
  git({
    cwd: root,
    args: [
      'init',
      '-q',
      '-b',
      'main',
    ],
  })

  for (const [
    path,
    text,
  ] of Object.entries(inputs)) {
    mkdirSync(
      dirname(join(
        root,
        path,
      )),
      { recursive: true },
    )
    writeFileSync(
      join(
        root,
        path,
      ),
      text,
    )
  }

  git({
    cwd: root,
    args: [
      'add',
      '.',
    ],
  })
  git({
    cwd: root,
    args: [
      'commit',
      '-q',
      '-m',
      'Voice inputs',
    ],
  })

  return root
}

function change({
  root,
  path,
  text,
}: {
  root: string
  path: string
  text: string
}) {
  mkdirSync(
    dirname(join(
      root,
      path,
    )),
    { recursive: true },
  )
  writeFileSync(
    join(
      root,
      path,
    ),
    text,
  )
  git({
    cwd: root,
    args: [
      'add',
      path,
    ],
  })
  git({
    cwd: root,
    args: [
      'commit',
      '-q',
      '-m',
      'Change ' + path,
    ],
  })
}

test(
  'two main commits outside voice inputs keep the saved voice program fingerprint',
  async () => {
    const root = repository()
    const first = await buildVersion({ root })
    expect(first.voiceProgram).toMatch(/^[a-f0-9]{64}$/)
    change({
      root,
      path: 'README.md',
      text: 'An application change\n',
    })
    const second = await buildVersion({ root })
    expect(second.commit).not.toBe(first.commit)
    expect(second).toMatchObject({ voiceProgram: first.voiceProgram })
    change({
      root,
      path: 'apps/web/src/message.ts',
      text: 'export const message = "Updated"\n',
    })
    const third = await buildVersion({ root })
    expect(third.commit).not.toBe(second.commit)
    expect(third).toMatchObject({ voiceProgram: first.voiceProgram })
    change({
      root,
      path: 'apps/voice-server/README.md',
      text: 'Documentation only\n',
    })
    expect((await buildVersion({ root })).voiceProgram).toBe(first.voiceProgram)
    const out = mkdtempSync(join(
      process.env.OTHRYS_HOME!,
      'voice-record-',
    ))
    writeBuildVersion({
      out,
      version: third,
    })
    expect(readBuildVersion({ out })).toEqual(third)
    expect(JSON.parse(readFileSync(
      join(
        out,
        'version.json',
      ),
      'utf8',
    ))).toMatchObject({ voiceProgram: first.voiceProgram })
  },
)

test(
  'changing any input of the voice program selects a different one',
  async () => {
    const root = repository()
    const seen = new Set([(await buildVersion({ root })).voiceProgram])

    for (const [
      path,
      text,
    ] of Object.entries(inputs)) {
      change({
        root,
        path,
        text: `${text}\n`,
      })
      const { voiceProgram } = await buildVersion({ root })
      expect(voiceProgram).toMatch(/^[a-f0-9]{64}$/)
      expect(
        seen.has(voiceProgram),
        path,
      ).toBe(false)
      seen.add(voiceProgram)
    }
  },
)
