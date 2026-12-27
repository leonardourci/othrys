// Runs for: install.sh, apps/server/setup
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'

// A computer with only these programs, whose stand-ins write down how they were called.
const computer = ({ programs }: { programs: Record<string, string> }) => {
  const root = mkdtempSync(join(
    tmpdir(),
    'install-',
  ))
  const bin = join(
    root,
    'bin',
  )
  const calls = join(
    root,
    'calls',
  )
  mkdirSync(bin)

  for (const [
    name,
    body,
  ] of Object.entries(programs)) {
    writeFileSync(
      join(
        bin,
        name,
      ),
      `#!/bin/sh\necho "${name} $*" >> "${calls}"\n${body}\n`,
      { mode: 0o755 },
    )
  }

  const run = ({ script }: { script: string }) => spawnSync(
    '/bin/sh',
    [script],
    {
      env: {
        HOME: root,
        PATH: `${bin}:/usr/bin:/bin`,
      },
      encoding: 'utf8',
    },
  )

  return {
    root,
    run,
    calls: () => existsSync(calls) ? readFileSync(
      calls,
      'utf8',
    ) : '',
  }
}

// The script as somebody gets it from the address: a file on its own, outside any clone.
const downloaded = ({
  root,
  release = '',
}: {
  root: string
  release?: string
}) => {
  const script = join(
    root,
    'install.sh',
  )
  const source = readFileSync(
    join(
      import.meta.dirname,
      '../../install.sh',
    ),
    'utf8',
  )
  writeFileSync(
    script,
    source.replace(
      '\nRELEASE=\n',
      `\nRELEASE=${release}\n`,
    ),
    { mode: 0o755 },
  )

  return script
}

const CLONES = 'for last; do :; done; mkdir -p "$last/.git"'

test(
  'an old Node stops the installation with one sentence before anything is fetched',
  () => {
    const {
      root,
      run,
      calls,
    } = computer({
      programs: {
        git: CLONES,
        node: 'exit 1',
        npx: '',
      },
    })
    const result = run({ script: downloaded({ root }) })

    expect(result.status).toBe(1)
    expect(result.stderr).toBe('Othrys needs Node 22.13 or newer. Install it from https://nodejs.org, then run this again.\n')
    expect(calls()).not.toMatch(/^(git|npx) /m)
  },
)

test(
  'the installation gets the source once, builds it and starts Othrys, and a second run uses the same source',
  () => {
    const {
      root,
      run,
      calls,
    } = computer({
      programs: {
        git: CLONES,
        node: '',
        npx: '',
      },
    })
    const script = downloaded({ root })
    const first = run({ script })
    const second = run({ script })

    expect([
      first.status,
      second.status,
    ]).toEqual([
      0,
      0,
    ])
    expect(calls().match(/^git .*clone /gm)).toHaveLength(1)
    expect(calls().match(/^npx .* install /gm)).toHaveLength(2)
    expect(calls().match(/^npx .* run build$/gm)).toHaveLength(2)
    expect(calls().match(/^node dist\/cli\/othrys\.js setup$/gm)).toHaveLength(2)
  },
)

test(
  'packages that cannot be fetched stop the installation with one sentence, and nothing is started',
  () => {
    const {
      root,
      run,
      calls,
    } = computer({
      programs: {
        git: CLONES,
        node: '',
        npx: 'exit 1',
      },
    })
    const result = run({ script: downloaded({ root }) })

    expect(result.status).toBe(1)
    expect(result.stderr).toContain('could not be installed. Check your connection, then run this again.')
    expect(calls()).not.toContain('setup')
  },
)

test(
  'the script of a release gets that release and its built server, builds nothing, and leaves a finished installation as it is',
  () => {
    const {
      root,
      run,
      calls,
    } = computer({
      programs: {
        git: CLONES,
        node: '',
        npx: '',
        curl: 'mkdir -p "$HOME/server/dist/cli" && echo built > "$HOME/server/dist/cli/othrys.js" && tar -czf "$3" -C "$HOME/server" dist',
      },
    })
    const script = downloaded({
      root,
      release: 'v1.2.3',
    })
    const first = run({ script })
    const second = run({ script })

    expect([
      first.status,
      second.status,
    ]).toEqual([
      0,
      0,
    ])
    expect(calls()).toContain('--branch v1.2.3 ')
    expect(calls().match(/^curl .*\/v1\.2\.3\/othrys-server-v1\.2\.3\.tar\.gz$/gm)).toHaveLength(1)
    expect(calls().match(/^npx .* install /gm)).toHaveLength(1)
    expect(calls()).not.toContain('run build')
    expect(calls().match(/^node dist\/cli\/othrys\.js setup$/gm)).toHaveLength(2)
  },
)
