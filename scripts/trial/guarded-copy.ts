import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { basename, join, relative, resolve } from 'node:path'

// Everything that starts, resumes or reaches outside a home: never copied.
const SKIPPED = new Set([
  'copies',
  'worktrees',
  'backups',
  'logs',
  'voice',
  'android-update',
  'runtime',
  'scratch',
  'hooks',
  'token',
  'server.json',
  'server.lock',
  'server.startup.json',
  'startup-boot.json',
  'server-startup.sqlite',
  'service.log',
])

// Commands the trial server must never run for real; each records its call and fails.
const BLOCKED = [
  'claude',
  'codex',
  'gh',
  'gh-axi',
  'tmux',
  'herdr',
  'tailscale',
  'launchctl',
  'systemctl',
  'open',
  'paseo',
]

const skipped = ({ path }: { path: string }) => {
  const name = basename(path)

  return SKIPPED.has(name) || name.startsWith('server.sock') || name.startsWith('sandbox-')
}

function shim({
  dir,
  name,
  script,
}: {
  dir: string
  name: string
  script: string
}): void {
  const path = join(
    dir,
    name,
  )
  writeFileSync(
    path,
    script,
  )
  chmodSync(
    path,
    0o755,
  )
}

export function guardedCopy({
  home,
  out,
}: {
  home: string
  out: string
}): {
  blocked: string
  bin: string
} {
  const source = resolve(home)
  const target = resolve(out)

  if (!existsSync(join(
    source,
    'home-format.json',
  ))) {
    throw new Error(`${source} is not an Othrys home (no home-format.json)`)
  }

  if (!relative(
    source,
    target,
  ).startsWith('..')) {
    throw new Error('the copy must be outside the home it copies')
  }

  if (existsSync(target) && readdirSync(target).length) {
    throw new Error(`${target} is not empty`)
  }

  cpSync(
    source,
    target,
    {
      recursive: true,
      // eslint-disable-next-line othrys/object-params -- Node's cpSync filter receives the source path.
      filter: path => !skipped({ path }),
    },
  )
  writeFileSync(
    join(
      target,
      'token',
    ),
    `${randomBytes(32).toString('hex')}\n`,
    { mode: 0o600 },
  )

  const settings = join(
    target,
    'settings.json',
  )

  if (existsSync(settings)) {
    const document = JSON.parse(readFileSync(
      settings,
      'utf8',
    ))
    const titans = readdirSync(join(
      target,
      'titans',
    ))
    document.global = {
      ...document.global,
      hiddenTitans: titans,
    }

    for (const project of Object.values<Record<string, unknown>>(document.projects ?? {})) {
      project.merge = 'owner'
    }

    writeFileSync(
      settings,
      `${JSON.stringify(
        document,
        null,
        2,
      )}\n`,
    )
  }

  const bin = join(
    target,
    'guard-bin',
  )
  const blocked = join(
    target,
    'blocked.log',
  )
  mkdirSync(bin)
  writeFileSync(
    blocked,
    '',
  )

  for (const name of BLOCKED) {
    shim({
      dir: bin,
      name,
      script: `#!/bin/sh\necho "${name} $*" >> '${blocked}'\necho "blocked: ${name}" >&2\nexit 1\n`,
    })
  }

  const git = execFileSync(
    'sh',
    [
      '-c',
      'command -v git',
    ],
    { encoding: 'utf8' },
  ).trim()
  shim({
    dir: bin,
    name: 'git',
    script: `#!/bin/sh\ncase "$1" in push|remote|fetch|pull) echo "git $*" >> '${blocked}'; echo "blocked: git $1" >&2; exit 1;; esac\nexec '${git}' "$@"\n`,
  })

  return {
    blocked,
    bin,
  }
}

if (process.argv[1]?.endsWith('guarded-copy.ts')) {
  const args = process.argv.slice(2)
  const value = ({ flag }: { flag: string }) => args[args.indexOf(flag) + 1]
  const home = value({ flag: '--home' })
  const out = value({ flag: '--out' })

  if (!home || !out) {
    console.error('usage: guarded-copy.ts --home <home to copy> --out <empty folder>')
    process.exit(2)
  }

  const {
    blocked,
    bin,
  } = guardedCopy({
    home,
    out,
  })
  console.log(`copied to ${out}; nothing was started.`)
  console.log(`serve it with: OTHRYS_HOME=${out} PATH=${bin}:$PATH othrys serve --port 0`)
  console.log(`every blocked call is listed in ${blocked}; any line there is a finding.`)
}
