import { createHash } from 'node:crypto'
import { runFile } from '#core/run-process.ts'

const INPUTS = [
  'apps/voice-server/src',
  'apps/voice-server/Cargo.toml',
  'apps/voice-server/Cargo.lock',
  'scripts/voice-server',
  'apps/server/voice/protocol.ts',
  'apps/server/cli/voice-inputs.ts',
  '.github/workflows/voice-programs.yml',
]

export async function voiceProgramFingerprint({
  root,
  commit,
}: {
  root: string
  commit: string
}) {
  const { stdout } = await runFile({
    command: 'git',
    args: [
      'ls-tree',
      commit,
      '--',
      ...INPUTS,
    ],
    options: { cwd: root },
    cacheMs: 0,
  })
  const objects = new Map<string, string>()

  for (const line of stdout.trim().split('\n')) {
    const entry = /^\d+ (blob|tree) ([a-f0-9]+)\t(.+)$/.exec(line)

    if (entry) {
      objects.set(
        entry[3],
        `${entry[1]}:${entry[2]}`,
      )
    }
  }

  if (INPUTS.some(path => !objects.has(path))) {
    return undefined
  }

  const hash = createHash('sha256').update('othrys-voice-program-v1\0')

  for (const path of INPUTS) {
    hash.update(`${path}\0${objects.get(path)}\0`)
  }

  return hash.digest('hex')
}
