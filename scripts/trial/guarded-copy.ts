import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { basename, join, relative, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { TITAN_ID } from '#titan/identity.ts'
import { HARNESSES } from '#agents/providers.ts'
import { NOT_DATA_NAMES, NOT_DATA_PREFIXES } from '#store/format-backup.ts'
import { GUARD_FOLDER, lockGuardedCopy, serveGuardedCopy } from './guarded-serve.ts'
import { controlRunnerTrial, serveRunnerTrial } from './runner-trial.ts'

const BLOCKED_COMMANDS = [
  ...HARNESSES,
  'gh',
  'gh-axi',
  'tmux',
  'herdr',
  'tailscale',
  'launchctl',
  'systemctl',
  'open',
  'osascript',
  'paseo',
]
const BLOCKED_GIT_COMMANDS = [
  'push',
  'remote',
  'fetch',
  'pull',
  'ls-remote',
  'clone',
]
const GIT_OPTIONS_WITH_VALUE = [
  '-C',
  '-c',
  '--git-dir',
  '--work-tree',
  '--namespace',
  '--config-env',
]

const neverCopied = ({
  path,
  home,
}: {
  path: string
  home: string
}) => {
  const pathInHome = relative(
    home,
    path,
  )
  const name = basename(pathInHome)
  const listedName = NOT_DATA_NAMES.has(pathInHome)
  const listedPrefix = NOT_DATA_PREFIXES.some(prefix => name.startsWith(prefix))

  return pathInHome === 'notifications' || listedName || listedPrefix
}

const titanFolders = ({ home }: { home: string }) => readdirSync(
  join(
    home,
    'titans',
  ),
  { withFileTypes: true },
).filter(entry => entry.isDirectory() && TITAN_ID.test(entry.name))
  .map(entry => entry.name)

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

  if (existsSync(target) && readdirSync(target).length) {
    throw new Error(`${target} is not empty`)
  }

  cpSync(
    source,
    target,
    {
      recursive: true,
      // eslint-disable-next-line othrys/object-params -- Node's cpSync filter receives the source path.
      filter: path => !neverCopied({
        path,
        home: source,
      }),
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
    document.global = {
      ...document.global,
      hiddenTitans: titanFolders({ home: target }),
    }

    for (const project of Object.values<Record<string, unknown>>(document.projects ?? {})) {
      project.merge = 'owner'
    }

    for (const agent of Object.values<{ command: string[] }>(document.global.agents ?? {})) {
      agent.command[0] = join(
        target,
        GUARD_FOLDER,
        'agent',
      )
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
    GUARD_FOLDER,
  )
  const blocked = join(
    target,
    'blocked.log',
  )
  mkdirSync(bin)
  writeFileSync(
    join(
      bin,
      'source.json',
    ),
    JSON.stringify({ home: source }),
  )
  writeFileSync(
    blocked,
    '',
  )

  for (const name of BLOCKED_COMMANDS) {
    shim({
      dir: bin,
      name,
      script: `#!/bin/sh\nprintf '%s\\n' "${name} $*" >> '${blocked}'\necho "blocked: ${name}" >&2\nexit 1\n`,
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
    script: `#!/bin/sh
subcommand=
takes_value=
for arg in "$@"; do
  if [ -n "$takes_value" ]; then
    takes_value=
    continue
  fi
  case "$arg" in
    ${GIT_OPTIONS_WITH_VALUE.join('|')}) takes_value=1 ;;
    -*) ;;
    *) subcommand=$arg; break ;;
  esac
done
case "$subcommand" in
  ${BLOCKED_GIT_COMMANDS.join('|')}) printf '%s\\n' "git $*" >> '${blocked}'; echo "blocked: git $subcommand" >&2; exit 1 ;;
esac
exec '${git}' "$@"
`,
  })

  lockGuardedCopy({ copy: target })

  return {
    blocked,
    bin,
  }
}

if (process.argv[1]?.endsWith('guarded-copy.ts')) {
  const { values } = parseArgs({
    options: {
      home: { type: 'string' },
      out: { type: 'string' },
      serve: { type: 'string' },
      build: { type: 'string' },
      runners: { type: 'boolean' },
      restart: { type: 'string' },
      stop: { type: 'string' },
    },
  })
  const {
    home,
    out,
    serve,
    build,
    runners,
    restart,
    stop,
  } = values

  if (restart || stop) {
    await controlRunnerTrial({
      copy: (restart ?? stop)!,
      action: restart ? 'restart' : 'stop',
      build,
    })
  } else if (serve && build && runners) {
    process.exitCode = await serveRunnerTrial({
      copy: serve,
      build,
    })
  } else if (serve && build) {
    process.exitCode = await serveGuardedCopy({
      copy: serve,
      build,
    })
    console.log(`the server ended with ${process.exitCode}; ${serve} is locked again.`)
  } else if (home && out) {
    const { blocked } = guardedCopy({
      home,
      out,
    })
    console.log(`copied to ${out}; nothing was started.`)
    console.log(`serve it on a Mac with: pnpm trial-guarded-copy --serve ${out} --build <build folder>`)
    console.log(`every blocked call is listed in ${blocked}; any line there is a finding.`)
  } else {
    console.error('usage: guarded-copy.ts --home <home to copy> --out <empty folder> | --serve <that folder> --build <build folder, such as dist>')
    process.exit(2)
  }
}
