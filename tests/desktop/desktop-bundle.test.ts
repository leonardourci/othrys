// Runs for: apps/desktop, apps/mobile, apps/server/setup, scripts/desktop
import { execFileSync, spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, onTestFinished, test } from 'vitest'

const SDK = '@anthropic-ai/claude-agent-sdk'
const bundler = join(
  import.meta.dirname,
  '../../scripts/desktop/bundle-server.ts',
)

test(
  'desktop bundles include the target platform SDK and reject a missing dependency',
  () => {
    const root = mkdtempSync(join(
      process.env.TMPDIR!,
      'desktop-bundle-',
    ))
    const bin = join(
      root,
      'bin',
    )
    mkdirSync(bin)
    const voiceProgram = 'f'.repeat(64)
    writeFileSync(
      join(
        bin,
        'pnpm',
      ),
      `#!/bin/sh\nmkdir -p dist\necho built > dist/server.js\necho '{"label":"v0.1.1-canary.3","commit":"abcdef0","voiceProgram":"${voiceProgram}"}' > dist/version.json\n`,
      { mode: 0o755 },
    )

    for (const directory of ['skills']) {
      mkdirSync(join(
        root,
        directory,
      ))
    }

    writeFileSync(
      join(
        root,
        'package.json',
      ),
      JSON.stringify({ dependencies: { [SDK]: '1.0.0' } }),
    )
    const sdk = join(
      root,
      'node_modules',
      SDK,
    )
    mkdirSync(
      sdk,
      { recursive: true },
    )
    writeFileSync(
      join(
        sdk,
        'package.json',
      ),
      JSON.stringify({
        optionalDependencies: {
          [`${SDK}-darwin-arm64`]: '1.0.0',
          [`${SDK}-darwin-x64`]: '1.0.0',
          [`${SDK}-linux-x64`]: '1.0.0',
        },
      }),
    )

    for (const architecture of [
      'arm64',
      'x64',
    ]) {
      const native = join(
        root,
        'node_modules',
        `${SDK}-darwin-${architecture}`,
      )
      mkdirSync(native)
      writeFileSync(
        join(
          native,
          'package.json',
        ),
        '{}',
      )
      writeFileSync(
        join(
          native,
          'claude',
        ),
        architecture,
        { mode: 0o755 },
      )
    }

    const linuxNative = join(
      root,
      'node_modules',
      `${SDK}-linux-x64`,
    )
    mkdirSync(linuxNative)
    writeFileSync(
      join(
        linuxNative,
        'package.json',
      ),
      '{}',
    )
    writeFileSync(
      join(
        linuxNative,
        'claude',
      ),
      'linux-x64',
      { mode: 0o755 },
    )

    const bundle = ({
      architecture,
      output,
      version,
      platform = 'darwin',
      buildDirectory,
    }: {
      architecture: string
      output: string
      version?: string
      platform?: NodeJS.Platform
      buildDirectory?: string
    }) => execFileSync(
      process.execPath,
      [
        '--input-type=module',
        '--eval',
        'const { bundleServer } = await import(process.argv[1]); await bundleServer({ architecture: process.argv[2], output: process.argv[3], platform: process.argv[4] })',
        bundler,
        architecture,
        output,
        platform,
      ],
      {
        cwd: root,
        env: {
          ...process.env,
          PATH: `${bin}:${process.env.PATH}`,
          OTHRYS_DESKTOP_VERSION: version,
          OTHRYS_BUILD_DIRECTORY: buildDirectory,
        },
        stdio: 'pipe',
      },
    )
    const arm = join(
      root,
      'arm',
    )
    bundle({
      architecture: 'arm64',
      output: arm,
    })
    expect(existsSync(join(
      arm,
      'node_modules',
      `${SDK}-darwin-arm64`,
      'claude',
    ))).toBe(true)
    expect(existsSync(join(
      arm,
      'node_modules',
      `${SDK}-darwin-x64`,
    ))).toBe(false)
    const intel = join(
      root,
      'intel',
    )
    bundle({
      architecture: 'x64',
      output: intel,
    })
    expect(existsSync(join(
      intel,
      'node_modules',
      `${SDK}-darwin-x64`,
      'claude',
    ))).toBe(true)
    expect(existsSync(join(
      intel,
      'node_modules',
      `${SDK}-darwin-arm64`,
    ))).toBe(false)

    const linux = join(
      root,
      'linux',
    )
    bundle({
      architecture: 'x64',
      output: linux,
      platform: 'linux',
    })
    expect(existsSync(join(
      linux,
      'node_modules',
      `${SDK}-linux-x64`,
      'claude',
    ))).toBe(true)
    expect(existsSync(join(
      linux,
      'node_modules',
      `${SDK}-darwin-x64`,
    ))).toBe(false)

    const released = join(
      root,
      'released',
    )
    bundle({
      architecture: 'arm64',
      output: released,
      version: '1.2.3',
    })
    expect(JSON.parse(readFileSync(
      join(
        released,
        'dist/version.json',
      ),
      'utf8',
    ))).toEqual({
      label: 'v1.2.3',
      commit: 'abcdef0',
      voiceProgram,
    })
    expect(JSON.parse(readFileSync(
      join(
        arm,
        'dist/version.json',
      ),
      'utf8',
    ))).toEqual({
      label: 'v0.1.1-canary.3',
      commit: 'abcdef0',
      voiceProgram,
    })
    expect(() => bundle({
      architecture: 'arm64',
      output: join(
        root,
        'invalid',
      ),
      version: 'invalid',
    })).toThrow()

    const prepared = join(
      root,
      'prepared',
    )
    mkdirSync(
      join(
        prepared,
        'dist',
      ),
      { recursive: true },
    )

    for (const name of [
      'package.json',
      'skills',
      'node_modules',
    ]) {
      cpSync(
        join(
          root,
          name,
        ),
        join(
          prepared,
          name,
        ),
        { recursive: true },
      )
    }

    const nativeExecutable = join(
      'node_modules',
      `${SDK}-darwin-arm64`,
      'claude',
    )
    writeFileSync(
      join(
        prepared,
        nativeExecutable,
      ),
      'prepared SDK',
    )
    writeFileSync(
      join(
        prepared,
        'dist/server.js',
      ),
      'prepared',
    )
    writeFileSync(
      join(
        prepared,
        'dist/version.json',
      ),
      JSON.stringify({
        label: 'v0.2.0',
        commit: '1234567',
        voiceProgram: 'a'.repeat(64),
      }),
    )
    writeFileSync(
      join(
        root,
        'dist/server.js',
      ),
      'active server',
    )
    const refreshed = join(
      root,
      'refreshed',
    )
    bundle({
      architecture: 'arm64',
      output: refreshed,
      buildDirectory: prepared,
    })
    expect(readFileSync(
      join(
        refreshed,
        nativeExecutable,
      ),
      'utf8',
    )).toBe('prepared SDK')
    expect(readFileSync(
      join(
        refreshed,
        'dist/server.js',
      ),
      'utf8',
    )).toBe('prepared')
    expect(JSON.parse(readFileSync(
      join(
        refreshed,
        'dist/version.json',
      ),
      'utf8',
    ))).toEqual({
      label: 'v0.2.0',
      commit: '1234567',
      voiceProgram: 'a'.repeat(64),
    })
    expect(readFileSync(
      join(
        root,
        'dist/server.js',
      ),
      'utf8',
    )).toBe('active server')

    rmSync(
      join(
        root,
        'node_modules',
        `${SDK}-darwin-x64`,
      ),
      { recursive: true },
    )
    expect(() => bundle({
      architecture: 'x64',
      output: join(
        root,
        'missing',
      ),
    })).toThrow()
  },
)

test(
  'the desktop app build starts on a machine that has not built the server yet, as in a release',
  () => {
    const checkout = mkdtempSync(join(
      tmpdir(),
      'desktop-build-',
    ))
    onTestFinished(() => rmSync(
      checkout,
      {
        recursive: true,
        force: true,
      },
    ))
    const root = join(
      import.meta.dirname,
      '..',
      '..',
    )

    for (const path of [
      'package.json',
      'apps/desktop/profile.ts',
      'apps/server',
      'scripts',
    ]) {
      cpSync(
        join(
          root,
          path,
        ),
        join(
          checkout,
          path,
        ),
        { recursive: true },
      )
    }

    symlinkSync(
      join(
        root,
        'node_modules',
      ),
      join(
        checkout,
        'node_modules',
      ),
    )
    const { scripts } = JSON.parse(readFileSync(
      join(
        checkout,
        'package.json',
      ),
      'utf8',
    )) as { scripts: Record<string, string> }
    const build = spawnSync(
      `${scripts['shell:desktop']} unknown-processor`,
      {
        cwd: checkout,
        encoding: 'utf8',
        env: {
          ...process.env,
          NODE_OPTIONS: '',
        },
        shell: true,
      },
    )
    expect(build.stderr).toContain('Build the desktop app on an arm64 or x64 Mac or Linux machine.')
  },
)
