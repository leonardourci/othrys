import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { setTimeout as pause } from 'node:timers/promises'

const WORKFLOW = 'quick-tests.yml'
const TYPES_ONLY = '--types'
const MAC = '--mac'
const SECONDS_BETWEEN_CHECKS = '60'
const WAIT_TRIES = 10
const PAUSE_MS = 2000
const TEST_FILE = /^tests\/\S+\.test\.ts$/
const RUN_URL = /\/actions\/runs\/(\d+)/

const fail = ({ message }: { message: string }): never => {
  console.error(message)
  process.exit(1)
}

const output = ({
  command,
  args,
}: {
  command: string
  args: string[]
}) => execFileSync(
  command,
  args,
  { encoding: 'utf8' },
).trim()

const git = ({ args }: { args: string[] }) => output({
  command: 'git',
  args,
})

const supplied = process.argv.slice(2)
const mac = supplied[0] === MAC
const args = mac ? supplied.slice(1) : supplied
const typesOnly = args.length === 1 && args[0] === TYPES_ONLY
const files = typesOnly ? [] : args
const unknown = files.filter(file => !TEST_FILE.test(file) || !existsSync(file))

if (args.length === 0 || unknown.length > 0) {
  fail({ message: `Name test files, such as tests/chat/chat.test.ts, or give only ${TYPES_ONLY}; prefix ${MAC} for macOS. Not a test file: ${unknown.join(', ') || 'none given'}` })
}

const branch = git({
  args: [
    'branch',
    '--show-current',
  ],
})
const head = git({
  args: [
    'rev-parse',
    'HEAD',
  ],
})
const [pushed] = git({
  args: [
    'ls-remote',
    'origin',
    `refs/heads/${branch}`,
  ],
}).split('\t')

if (pushed !== head) {
  fail({ message: `Push ${branch} first: GitHub tests the pushed commit, and yours is ${head}.` })
}

const dispatch = [
  'workflow',
  'run',
  WORKFLOW,
  '--ref',
  branch,
  '--raw-field',
  `files=${files.join(' ')}`,
]

if (mac) {
  dispatch.push(
    '--raw-field',
    'runner=macos-15-intel',
  )
}

const started = output({
  command: 'gh',
  args: dispatch,
})
const run = RUN_URL.exec(started)?.[1]

if (!run) {
  throw new Error(`gh did not name the run it started: ${started}`)
}

console.log(started)

const wait = () => spawnSync(
  'gh',
  [
    'run',
    'watch',
    run,
    '--interval',
    SECONDS_BETWEEN_CHECKS,
  ],
  {
    stdio: [
      'ignore',
      'ignore',
      'inherit',
    ],
  },
)

const readConclusion = () => spawnSync(
  'gh',
  [
    'run',
    'view',
    run,
    '--json',
    'conclusion',
    '--jq',
    '.conclusion',
  ],
  { encoding: 'utf8' },
).stdout.trim()

let conclusion = ''

for (let tries = 0; !conclusion && tries < WAIT_TRIES; tries++) {
  if (tries > 0) {
    await pause(PAUSE_MS)
  }

  wait()
  conclusion = readConclusion()
}

if (!conclusion) {
  fail({ message: `GitHub gave no result for this run, which may still go on: ${started}` })
}

if (conclusion === 'success') {
  console.log('Passed. This does not replace the full run.')
} else {
  spawnSync(
    'gh',
    [
      'run',
      'view',
      run,
      '--log-failed',
    ],
    { stdio: 'inherit' },
  )
  process.exitCode = 1
}
