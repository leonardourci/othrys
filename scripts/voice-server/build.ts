import { spawnSync } from 'node:child_process'
import { join } from 'node:path'

const root = join(
  import.meta.dirname,
  '..',
  '..',
)
const result = spawnSync(
  'cargo',
  [
    'build',
    '--locked',
    '--release',
    '--manifest-path',
    join(
      root,
      'apps',
      'voice-server',
      'Cargo.toml',
    ),
  ],
  {
    cwd: root,
    stdio: 'inherit',
  },
)

if (result.error) {
  process.stderr.write('Install Rust and CMake to build the bundled voice server.\n')
  process.exit(1)
}

process.exit(result.status ?? 1)
