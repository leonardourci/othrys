import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const [archive] = process.argv.slice(2)

if (!archive) {
  throw new Error('Usage: check-package.ts <server archive>')
}

const CONFIGS = {
  claude: 'settings.json',
  codex: 'hooks.json',
}

// Installs the hooks from the finished package in an empty home, as an upgrade does, and fires one of each harness.
const work = mkdtempSync(join(
  tmpdir(),
  'othrys-package-',
))
const install = join(
  work,
  'install',
)
mkdirSync(install)
execFileSync(
  'tar',
  [
    '-xzf',
    archive,
    '-C',
    install,
  ],
)
symlinkSync(
  resolve('node_modules'),
  join(
    install,
    'node_modules',
  ),
)
writeFileSync(
  join(
    install,
    'package.json',
  ),
  readFileSync('package.json'),
)

const folder = ({ name }: { name: string }) => {
  const path = join(
    work,
    name,
  )
  mkdirSync(path)

  return path
}

const home = folder({ name: 'home' })
const logins = {
  claude: folder({ name: 'claude' }),
  codex: folder({ name: 'codex' }),
}
const env = {
  PATH: process.env.PATH,
  HOME: work,
  OTHRYS_HOME: home,
  CLAUDE_CONFIG_DIR: logins.claude,
  CODEX_HOME: logins.codex,
}

for (const harness of [
  'claude',
  'codex',
] as const) {
  execFileSync(
    process.execPath,
    [
      join(
        install,
        'dist',
        'cli',
        'othrys.js',
      ),
      'setup',
      'hooks',
      '--harness',
      harness,
      '--allow-custom-home',
    ],
    {
      cwd: work,
      env,
      stdio: 'inherit',
    },
  )
  const { hooks } = JSON.parse(readFileSync(
    join(
      logins[harness],
      CONFIGS[harness],
    ),
    'utf8',
  )) as { hooks: { Stop: { hooks: { command: string }[] }[] } }
  const session = `package-${harness}`
  spawnSync(
    'sh',
    [
      '-c',
      hooks.Stop[0]!.hooks[0]!.command,
    ],
    {
      env,
      input: JSON.stringify({ session_id: session }),
    },
  )
  const spool = join(
    home,
    'titans',
    'default',
    'spool',
  )
  const reports = readdirSync(spool).map(name => readFileSync(
    join(
      spool,
      name,
    ),
    'utf8',
  ))

  if (!reports.some(report => report.includes(session))) {
    throw new Error(`The ${harness} hook installed from the package did not report`)
  }
}

console.log('The hooks of the finished package install in an empty home and report.')
