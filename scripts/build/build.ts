import { bundleVoice } from '#voice-scripts/bundle.ts'
import { bundleVitals } from '#vitals-scripts/bundle.ts'
import { bundleHookProgram } from '#hook-program-scripts/bundle.ts'
import { execFileSync } from 'node:child_process'
import { copyFileSync, chmodSync, cpSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { extname, join } from 'node:path'
import { brotliCompressSync } from 'node:zlib'
import { buildVersion, writeBuildVersion } from '#cli/version.ts'
import { changelogData } from '#changelog/notes.ts'
import { stagedBuild } from '#upgrade/staged-build.ts'
import { RUNTIME_LAYOUT } from '#upgrade/artifacts.ts'

const EXECUTABLE_MODE = 0o755

const COMPRESSIBLE = new Set([
  '.js',
  '.css',
  '.svg',
  '.ttf',
  '.webmanifest',
])

const root = join(
  import.meta.dirname,
  '..',
  '..',
)

const run = ({
  command,
  args,
  env = process.env,
}: {
  command: string
  args: string[]
  env?: NodeJS.ProcessEnv
}) => execFileSync(
  command,
  args,
  {
    cwd: root,
    stdio: 'inherit',
    env,
  },
)

const saveBrotliCopies = ({ web }: { web: string }) => {
  const entries = readdirSync(
    web,
    {
      recursive: true,
      withFileTypes: true,
    },
  )

  for (const entry of entries) {
    if (!entry.isFile() || !COMPRESSIBLE.has(extname(entry.name))) {
      continue
    }

    const file = join(
      entry.parentPath,
      entry.name,
    )
    writeFileSync(
      `${file}.br`,
      brotliCompressSync(readFileSync(file)),
    )
  }
}

try {
  const version = await buildVersion({ root })
  stagedBuild({
    root,
    build: ({ out }) => {
      run({
        command: 'tsc',
        args: [
          '-p',
          'tsconfig.build.json',
          '--outDir',
          out,
        ],
      })
      copyFileSync(
        join(
          root,
          'apps/server/store/home-format.json',
        ),
        join(
          out,
          'store/home-format.json',
        ),
      )
      cpSync(
        join(
          root,
          'setup/config',
        ),
        join(
          out,
          'workers',
        ),
        { recursive: true },
      )
      chmodSync(
        join(
          out,
          'cli/othrys.js',
        ),
        EXECUTABLE_MODE,
      )
      writeBuildVersion({
        out,
        version,
      })
      writeFileSync(
        join(
          out,
          'runtime-layout',
        ),
        RUNTIME_LAYOUT,
      )

      const alias = join(
        out,
        'cli/othrys-axi.js',
      )
      writeFileSync(
        alias,
        "#!/usr/bin/env node\nimport './othrys.js'\n",
      )
      chmodSync(
        alias,
        EXECUTABLE_MODE,
      )

      const voiceBundled = bundleVoice({
        root,
        out,
      })

      if (process.env.OTHRYS_REQUIRE_VOICE === '1' && !voiceBundled) {
        throw new Error('Build the voice server with pnpm voice:build before packaging a release')
      }

      const hooksBundled = bundleHookProgram({
        root,
        out,
      })

      if (process.env.OTHRYS_REQUIRE_HOOKS === '1' && !hooksBundled) {
        throw new Error('This build has no hook program: hook-program/built is empty and cargo did not build one')
      }

      if (!hooksBundled) {
        console.warn('Built without the hook program. Install Rust to report outside sessions through hooks.')
      }

      const vitals = bundleVitals({
        root,
        out,
      })

      if (process.env.OTHRYS_REQUIRE_VITALS === '1' && !vitals.length) {
        throw new Error('This build has no othrys-vitals: apps/vitals/built is empty')
      }

      const web = join(
        out,
        'ui',
      )
      run({
        command: 'vite',
        args: [
          'build',
          '--configLoader',
          'native',
          '--config',
          'apps/web/vite.config.ts',
          '--outDir',
          web,
        ],
        env: {
          ...process.env,
          NODE_OPTIONS: '--conditions=source',
        },
      })
      writeFileSync(
        join(
          web,
          'changelog.json',
        ),
        JSON.stringify(changelogData({ root })),
      )
      saveBrotliCopies({ web })
    },
  })
} catch (error) {
  // The failed command already printed why; a stack trace would push that out of the last lines an upgrade reports.
  console.error((error as Error).message)
  process.exitCode = 1
}
