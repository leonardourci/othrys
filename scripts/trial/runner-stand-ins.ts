import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { connect } from 'node:net'
import { randomUUID } from 'node:crypto'
import { WebSocket } from 'ws'
import { GUARD_FOLDER } from './guarded-serve.ts'
import { TRIAL_TIMEOUT_MS } from './runner-trial.ts'

const TRIAL_ACCOUNT = 'codex:guarded-trial'

export async function chooseStandIn({
  copy,
  titan,
  port,
  socket,
}: {
  copy: string
  titan: string
  port: number
  socket: string
}): Promise<void> {
  const token = readFileSync(
    join(
      copy,
      'token',
    ),
    'utf8',
  ).trim()
  const page = new WebSocket(
    `ws://127.0.0.1:${port}/titan/${titan}/ws?token=${encodeURIComponent(token)}`,
    {
      createConnection: () => connect(socket),
    },
  )
  const commands = [
    [
      'set',
      '--accounts',
      TRIAL_ACCOUNT,
    ],
    [
      'agent',
      '--harness',
      'codex',
      '--account',
      TRIAL_ACCOUNT,
    ],
  ]
  let command = 0
  let id: string

  const send = () => {
    id = randomUUID()
    page.send(JSON.stringify({
      type: 'command',
      id,
      name: 'titan',
      args: commands[command],
    }))
  }

  let timer: NodeJS.Timeout | undefined

  try {
    await new Promise<void>((
      resolve,
      reject,
    ) => {
      timer = setTimeout(
        () => reject(new Error('stand-in agent choice timed out')),
        TRIAL_TIMEOUT_MS,
      )
      page.on(
        'error',
        reject,
      )
      page.on(
        'close',
        () => reject(new Error('stand-in page closed before its receipt')),
      )
      page.on(
        'message',
        message => {
          const answer = JSON.parse(String(message)) as {
            id?: string
            type: string
            error?: string
          }

          if (answer.id !== id) {
            return
          }

          if (answer.type === 'receipt') {
            command++

            if (command === commands.length) {
              resolve()
            } else {
              send()
            }
          } else {
            reject(new Error(`stand-in agent choice failed: ${answer.error ?? answer.type}`))
          }
        },
      )
      page.on(
        'open',
        send,
      )
    })
  } finally {
    clearTimeout(timer); page.terminate()
  }
}

export function prepareStandIns({ copy }: { copy: string }): { titan: string } {
  const bin = join(
    copy,
    GUARD_FOLDER,
  )
  const identity = join(
    bin,
    'stand-ins.json',
  )

  if (existsSync(identity)) {
    return JSON.parse(readFileSync(
      identity,
      'utf8',
    )) as { titan: string }
  }

  const titan = 'guarded-trial'
  const account = TRIAL_ACCOUNT
  const accountFolder = join(
    copy,
    'trial-account',
  )
  const project = join(
    copy,
    'trial-project',
  )

  for (const path of [
    accountFolder,
    project,
    join(
      copy,
      'tmp',
    ),
    join(
      bin,
      'agents',
    ),
  ]) {
    mkdirSync(
      path,
      { recursive: true },
    )
  }

  const fixture = join(
    import.meta.dirname,
    '../../tests/setup/fixtures',
  )
  copyFileSync(
    join(
      fixture,
      'codex-agent.mjs',
    ),
    join(
      bin,
      'codex-agent.mjs',
    ),
  )
  copyFileSync(
    join(
      fixture,
      'agents/codex.json',
    ),
    join(
      bin,
      'agents/codex.json',
    ),
  )
  symlinkSync(
    process.execPath,
    join(
      bin,
      'node',
    ),
  )
  const codex = join(
    bin,
    'codex',
  )
  writeFileSync(
    codex,
    `#!/bin/sh
if [ "$CODEX_HOME" != '${accountFolder}' ]; then
  echo 'blocked: non-trial Codex account' >&2
  exit 1
fi
exec '${process.execPath}' '${join(
  bin,
  'codex-agent.mjs',
)}' "$@"
`,
  )
  chmodSync(
    codex,
    0o755,
  )
  const settingsPath = join(
    copy,
    'settings.json',
  )
  const document = JSON.parse(readFileSync(
    settingsPath,
    'utf8',
  ))
  document.global = {
    ...document.global,
    agentsInRunner: true,
    runnerPort: 0,
  }
  document.accounts ??= {}

  for (const old of Object.values<{ folder?: string }>(document.accounts)) {
    old.folder = join(
      copy,
      'blocked-account',
    )
  }

  document.accounts[account] = {
    provider: 'codex',
    folder: accountFolder,
  }
  document.titans ??= {}

  if (existsSync(join(
    copy,
    'titans',
    titan,
  )) || document.titans[titan]) {
    throw new Error('guarded-trial Titan already exists; make a fresh guarded copy')
  }

  const limits = {
    folders: [project],
    accounts: [account],
  }
  document.titans[titan] = { helper: 'off' }

  const moved = Object.values<{ folders?: string[] }>(document.titans)
    .some(({ folders }) => folders)

  // A copy that still has poleis moves to Titans in the trial, so the stand-in moves with the others.
  if (document.poleis && !moved) {
    document.poleis[titan] = limits
    document.titans[titan].polis = titan
  } else {
    Object.assign(
      document.titans[titan],
      limits,
    )
  }

  document.dispatch = {
    ...document.dispatch,
    main: account,
    default: [{ harness: 'codex' }],
    rules: {},
    levels: Object.fromEntries([
      'simple',
      'medium',
      'hard',
      'premium',
    ].map(level => [
      level,
      {
        when: `${level} work`,
        effort: 'medium',
        models: [{ harness: 'codex' }],
      },
    ])),
  }
  writeFileSync(
    settingsPath,
    `${JSON.stringify(
      document,
      null,
      2,
    )}\n`,
  )
  writeFileSync(
    identity,
    JSON.stringify({ titan }),
  )

  return { titan }
}
