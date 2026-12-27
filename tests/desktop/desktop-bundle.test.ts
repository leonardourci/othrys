// Runs for: apps/desktop, apps/mobile, apps/server/setup, scripts/desktop
import { execFileSync, spawnSync } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, onTestFinished, test } from 'vitest'

const SDK = '@anthropic-ai/claude-agent-sdk'
const repository = join(
  import.meta.dirname,
  '../..',
)
const bundler = join(
  repository,
  'scripts/desktop/bundle-server.ts',
)
const LINUX_MAC_OR_WINDOWS_PROGRAM_START = /^(7f454c46|cffaedfe|cafebabe|4d5a)/

function isNativeProgram({ path }: { path: string }) {
  if (!statSync(path).isFile()) {
    return false
  }

  const firstBytes = readFileSync(path).toString(
    'hex',
    0,
    4,
  )

  return LINUX_MAC_OR_WINDOWS_PROGRAM_START.test(firstBytes)
}

const packageIn = ({ folder }: { folder: string }) => JSON.parse(readFileSync(
  join(
    folder,
    'package.json',
  ),
  'utf8',
)) as {
  dependencies?: Record<string, string>
  peerDependencies?: Record<string, string>
  peerDependenciesMeta?: Record<string, { optional?: boolean }>
}

function missingPackages({ packages }: { packages: string }) {
  const copied = readdirSync(packages).flatMap(name => name.startsWith('@')
    ? readdirSync(join(
      packages,
      name,
    )).map(inScope => `${name}/${inScope}`)
    : name)

  return copied.flatMap(name => {
    const {
      dependencies = {},
      peerDependencies = {},
      peerDependenciesMeta = {},
    } = packageIn({
      folder: join(
        packages,
        name,
      ),
    })
    const requiredPeers = Object.keys(peerDependencies)
      .filter(peer => !peerDependenciesMeta[peer]?.optional)

    return [
      ...Object.keys(dependencies),
      ...requiredPeers,
    ].filter(needed => !copied.includes(needed))
      .map(needed => `${name} needs ${needed}`)
  }).sort()
}

function bundleInto({
  output,
  cwd,
  env,
}: {
  output: string
  cwd: string
  env: NodeJS.ProcessEnv
}) {
  execFileSync(
    process.execPath,
    [
      '--input-type=module',
      '--eval',
      'const { bundleServer } = await import(process.argv[1]); await bundleServer({ output: process.argv[2] })',
      bundler,
      output,
    ],
    {
      cwd,
      env: {
        ...process.env,
        ...env,
      },
      stdio: 'pipe',
    },
  )
}

test(
  'desktop bundles carry the prepared build and its version, and reject a missing dependency',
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
    writeFileSync(
      join(
        bin,
        'pnpm',
      ),
      '#!/bin/sh\nmkdir -p dist\necho built > dist/server.js\necho \'{"label":"v0.1.1-canary.3","commit":"abcdef0"}\' > dist/version.json\n',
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
      '{}',
    )
    writeFileSync(
      join(
        sdk,
        'sdk.mjs',
      ),
      'installed SDK',
    )

    const bundle = ({
      output,
      version,
      buildDirectory,
    }: {
      output: string
      version?: string
      buildDirectory?: string
    }) => bundleInto({
      output,
      cwd: root,
      env: {
        PATH: `${bin}:${process.env.PATH}`,
        OTHRYS_DESKTOP_VERSION: version,
        OTHRYS_BUILD_DIRECTORY: buildDirectory,
      },
    })
    const built = join(
      root,
      'built',
    )
    bundle({ output: built })

    const released = join(
      root,
      'released',
    )
    bundle({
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
    })
    expect(JSON.parse(readFileSync(
      join(
        built,
        'dist/version.json',
      ),
      'utf8',
    ))).toEqual({
      label: 'v0.1.1-canary.3',
      commit: 'abcdef0',
    })
    expect(() => bundle({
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

    const sdkCode = join(
      'node_modules',
      SDK,
      'sdk.mjs',
    )
    writeFileSync(
      join(
        prepared,
        sdkCode,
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
      output: refreshed,
      buildDirectory: prepared,
    })
    expect(readFileSync(
      join(
        refreshed,
        sdkCode,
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
    })
    expect(readFileSync(
      join(
        root,
        'dist/server.js',
      ),
      'utf8',
    )).toBe('active server')

    rmSync(
      sdk,
      { recursive: true },
    )
    expect(() => bundle({
      output: join(
        root,
        'missing',
      ),
    })).toThrow()
  },
)

test(
  'the packages in the desktop app find what they need, hold no program of an agent, and the Claude SDK works without one',
  () => {
    const root = mkdtempSync(join(
      process.env.TMPDIR!,
      'desktop-packages-',
    ))
    onTestFinished(() => rmSync(
      root,
      {
        recursive: true,
        force: true,
      },
    ))
    const prepared = join(
      root,
      'prepared',
    )

    for (const directory of [
      'dist',
      'skills',
    ]) {
      mkdirSync(
        join(
          prepared,
          directory,
        ),
        { recursive: true },
      )
    }

    cpSync(
      join(
        repository,
        'package.json',
      ),
      join(
        prepared,
        'package.json',
      ),
    )
    symlinkSync(
      join(
        repository,
        'node_modules',
      ),
      join(
        prepared,
        'node_modules',
      ),
    )
    const output = join(
      root,
      'server',
    )
    bundleInto({
      output,
      cwd: root,
      env: { OTHRYS_BUILD_DIRECTORY: prepared },
    })
    const packages = join(
      output,
      'node_modules',
    )
    const programs = readdirSync(
      packages,
      {
        recursive: true,
        encoding: 'utf8',
      },
    ).filter(file => isNativeProgram({
      path: join(
        packages,
        file,
      ),
    }))
    expect(programs).toEqual([])

    const load = spawnSync(
      process.execPath,
      [
        '--input-type=module',
        '--eval',
        Object.keys(packageIn({ folder: output }).dependencies!)
          .map(name => `await import('${name}')`)
          .join('\n'),
      ],
      {
        cwd: output,
        encoding: 'utf8',
      },
    )
    expect(load.stderr).toBe('')
    // KEEP: Only the types of the Claude SDK import these two; its code brings its own copy of them.
    expect(missingPackages({ packages })).toEqual([
      `${SDK} needs @anthropic-ai/sdk`,
      `${SDK} needs @modelcontextprotocol/sdk`,
    ])

    const emptyPath = join(
      root,
      'empty',
    )
    mkdirSync(emptyPath)
    const answer = execFileSync(
      process.execPath,
      [
        '--input-type=module',
        '--eval',
        `const { query } = await import('${SDK}'); const claude = query({ prompt: (async function* () {})(), options: { pathToClaudeCodeExecutable: 'claude' } }); await claude.supportedModels().catch(error => console.log(error.message))`,
      ],
      {
        cwd: output,
        env: {
          HOME: root,
          PATH: emptyPath,
        },
        encoding: 'utf8',
      },
    )
    expect(answer).toContain('Claude Code native binary not found at claude.')
  },
)

test(
  'the check of a packed server passes when it starts and runs an agent, and fails when one of its packages is missing',
  () => {
    const root = mkdtempSync(join(
      process.env.TMPDIR!,
      'desktop-server-',
    ))
    onTestFinished(() => rmSync(
      root,
      {
        recursive: true,
        force: true,
      },
    ))
    const output = join(
      root,
      'server',
    )
    bundleInto({
      output,
      cwd: root,
      env: { OTHRYS_BUILD_DIRECTORY: repository },
    })
    const check = () => spawnSync(
      process.execPath,
      [
        join(
          repository,
          'scripts/desktop/check-server.ts',
        ),
        process.execPath,
        output,
      ],
      { encoding: 'utf8' },
    )
    const passed = check()
    expect(
      passed.status,
      passed.stderr,
    ).toBe(0)
    expect(passed.stdout).toContain('Verified an agent in the runner')

    rmSync(
      join(
        output,
        'node_modules',
        'yaml',
      ),
      { recursive: true },
    )
    const failed = check()
    expect(failed.stderr).toContain('The packed server ended before it answered')
    expect(failed.status).toBe(1)
  },
)

test(
  'an installation brings the Claude SDK without its copy of Claude Code',
  () => {
    const sdk = createRequire(bundler).resolve(SDK)
    const program = `${SDK}-${process.platform}-${process.arch}/claude`

    expect(() => createRequire(sdk).resolve(program)).toThrow('Cannot find module')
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

    for (const path of [
      'package.json',
      'apps/desktop/profile.ts',
      'apps/server',
      'scripts',
    ]) {
      cpSync(
        join(
          repository,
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
        repository,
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
