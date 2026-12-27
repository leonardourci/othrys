// Runs for: apps/server/cli/version-name.ts, apps/server/cli/version.ts, apps/server/cli/voice-inputs.ts, apps/server/programs, apps/server/upgrade, apps/server/voice, apps/voice-server, apps/web/src/voice, scripts/build, scripts/vitals, scripts/voice-server
import { spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { expect, test } from 'vitest'
import { git } from '../setup/upgrade.ts'
import { RUNTIME_LAYOUT } from '#upgrade/artifacts.ts'

const BUILD_TIMEOUT_MS = 30_000

test(
  'the build entry bundles the native executable, permits source builds, refuses an incomplete release, and ends with what matters while the bundler writes to a log',
  () => {
    const root = join(
      process.env.TMPDIR!,
      'voice-build',
    )
    mkdirSync(
      root,
      { recursive: true },
    )
    const repository = resolve(
      import.meta.dirname,
      '..',
      '..',
    )

    for (const folder of [
      'scripts/build',
      'scripts/hook',
      'scripts/vitals',
      'scripts/voice-server',
    ]) {
      cpSync(
        join(
          repository,
          folder,
        ),
        join(
          root,
          folder,
        ),
        { recursive: true },
      )
    }

    for (const file of [
      'apps/server/changelog/linked-text.ts',
      'apps/server/changelog/notes.ts',
      'apps/server/cli/version.ts',
      'apps/server/cli/version-name.ts',
      'apps/server/cli/voice-inputs.ts',
      'apps/server/app/run-process.ts',
      'apps/server/diagnostics/diagnostics.ts',
      'apps/server/diagnostics/log-line.ts',
      'apps/server/diagnostics/context.ts',
      'apps/server/diagnostics/log-failure.ts',
      'apps/server/diagnostics/repeated-lines.ts',
      'apps/server/store/installation.ts',
      'apps/server/store/paths.ts',
      'apps/server/store/storage.ts',
      'setup/config/titan-accounts.example.json',
      'setup/config/titan-dispatch.example.json',
    ]) {
      const destination = join(
        root,
        file,
      )
      mkdirSync(
        dirname(destination),
        { recursive: true },
      )
      cpSync(
        join(
          repository,
          file,
        ),
        destination,
      )
    }

    const upgrade = join(
      root,
      'apps/server/upgrade',
    )
    mkdirSync(
      upgrade,
      { recursive: true },
    )
    cpSync(
      join(
        repository,
        'apps/server/upgrade/staged-build.ts',
      ),
      join(
        upgrade,
        'staged-build.ts',
      ),
    )
    writeFileSync(
      join(
        upgrade,
        'artifacts.ts',
      ),
      `export const RUNTIME_LAYOUT = ${JSON.stringify(RUNTIME_LAYOUT)}\n`,
    )
    const manifest = JSON.parse(readFileSync(
      join(
        repository,
        'package.json',
      ),
      'utf8',
    ))
    writeFileSync(
      join(
        root,
        'package.json',
      ),
      JSON.stringify(manifest),
    )
    symlinkSync(
      join(
        repository,
        'node_modules',
      ),
      join(
        root,
        'node_modules',
      ),
      'dir',
    )
    writeFileSync(
      join(
        root,
        'apps/server/cli/othrys.ts',
      ),
      '#!/usr/bin/env node\nexport const fixture = true\n',
    )
    writeFileSync(
      join(
        root,
        'apps/server/store/fixture.ts',
      ),
      'export const fixture = true\n',
    )
    writeFileSync(
      join(
        root,
        'apps/server/store/home-format.json',
      ),
      '{}',
    )
    writeFileSync(
      join(
        root,
        'tsconfig.build.json',
      ),
      JSON.stringify({
        compilerOptions: {
          target: 'ESNext',
          module: 'NodeNext',
          moduleResolution: 'NodeNext',
          customConditions: ['source'],
          rewriteRelativeImportExtensions: true,
          rootDir: 'apps/server',
          outDir: 'dist',
          types: ['node'],
          skipLibCheck: true,
        },
        include: ['apps/server'],
      }),
    )
    mkdirSync(
      join(
        root,
        'apps/web',
      ),
      { recursive: true },
    )
    writeFileSync(
      join(
        root,
        'apps/web/index.html',
      ),
      '<html><body>Build fixture</body></html>',
    )
    writeFileSync(
      join(
        root,
        'apps/web/vite.config.ts',
      ),
      'export default { root: import.meta.dirname }\n',
    )

    for (const path of [
      'apps/voice-server/src',
      'apps/voice-server/Cargo.toml',
      'apps/voice-server/Cargo.lock',
      'apps/server/voice/protocol.ts',
      '.github/workflows/voice-programs.yml',
    ]) {
      const destination = join(
        root,
        path,
      )
      mkdirSync(
        dirname(destination),
        { recursive: true },
      )
      cpSync(
        join(
          repository,
          path,
        ),
        destination,
        { recursive: true },
      )
    }

    git({
      cwd: root,
      args: [
        'init',
        '-q',
        '-b',
        'main',
      ],
    })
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
        'Build fixture',
      ],
    })
    const target = join(
      root,
      'native-target',
    )
    const build = ({ required }: { required: boolean }) => spawnSync(
      process.execPath,
      [
        '--conditions=source',
        'scripts/build/build.ts',
      ],
      {
        cwd: root,
        env: {
          ...process.env,
          PATH: `${join(
            repository,
            'node_modules/.bin',
          )}:${process.env.PATH}`,
          CARGO_TARGET_DIR: target,
          CARGO_BUILD_TARGET: '',
          OTHRYS_REQUIRE_VOICE: required ? '1' : '',
        },
        encoding: 'utf8',
        timeout: BUILD_TIMEOUT_MS,
      },
    )
    const optional = build({ required: false })
    expect(
      optional.status,
      optional.stdout + optional.stderr,
    ).toBe(0)
    const bundlerWords = /vite v/
    expect(optional.stdout + optional.stderr).not.toMatch(bundlerWords)
    expect(optional.stdout.trim().split('\n')
      .at(-1)).toBe('Othrys is built. What the page\'s bundler had to say is in dist/build.log.')
    expect(optional.stderr.trim().split('\n')
      .at(-1)).toContain('install Rust from https://rustup.rs')
    expect(readFileSync(
      join(
        root,
        'dist/build.log',
      ),
      'utf8',
    )).toMatch(bundlerWords)
    const version = JSON.parse(readFileSync(
      join(
        root,
        'dist/version.json',
      ),
      'utf8',
    ))
    expect(version.commit).toMatch(/^[a-f0-9]{40}$/)
    expect(version.voiceProgram).toMatch(/^[a-f0-9]{64}$/)
    expect(existsSync(join(
      root,
      'dist/ui/index.html',
    ))).toBe(true)
    expect(existsSync(join(
      root,
      'dist/voice-server',
    ))).toBe(false)
    const name = process.platform === 'win32' ? 'othrys-voice-server.exe' : 'othrys-voice-server'
    const release = join(
      target,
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
    const bundled = build({ required: true })
    expect(
      bundled.status,
      bundled.stdout + bundled.stderr,
    ).toBe(0)
    const destination = join(
      root,
      'dist/voice-server',
      name,
    )
    expect(readFileSync(
      destination,
      'utf8',
    )).toBe('fixture-native-program')

    if (process.platform !== 'win32') {
      expect(statSync(destination).mode & 0o111).toBe(0o111)
    }

    rmSync(join(
      release,
      name,
    ))
    const incomplete = build({ required: true })
    expect(incomplete.status).toBe(1)
    expect(incomplete.stderr).toContain('Build the voice server with pnpm voice:build')

    writeFileSync(
      join(
        root,
        'apps/web/index.html',
      ),
      '<html><body><script type="module" src="./missing.ts"></script></body></html>',
    )
    const broken = build({ required: false })
    expect(broken.status).toBe(1)
    expect(broken.stderr).toContain('missing.ts')
    expect(readFileSync(
      destination,
      'utf8',
    )).toBe('fixture-native-program')
  },
)
