import { spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'

const PROGRAM = process.platform === 'win32' ? 'othrys-voice-server.exe' : 'othrys-voice-server'
const folder = join(
  import.meta.dirname,
  '../../apps/voice-server',
)
const { status } = spawnSync(
  'cargo',
  [
    'build',
    '--locked',
    '--release',
    '--target-dir',
    'target',
  ],
  {
    cwd: folder,
    stdio: 'inherit',
  },
)

if (status !== 0) {
  process.stderr.write('Building the voice server needs Rust, CMake and a C++ compiler.\n')
  process.exit(1)
}

const built = join(
  folder,
  'built',
  `${process.platform}-${process.arch}`,
)
mkdirSync(
  built,
  { recursive: true },
)
copyFileSync(
  join(
    folder,
    'target/release',
    PROGRAM,
  ),
  join(
    built,
    PROGRAM,
  ),
)
