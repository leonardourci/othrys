import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { until } from '../until.ts'
import { writeRecord } from './write-record.ts'

const [
  , , , action,
  name,
] = process.argv
const loaded = join(
  process.env.OTHRYS_HOME,
  'loaded-unit',
)
const path = join(
  process.env.XDG_CONFIG_HOME || join(
    homedir(),
    '.config',
  ),
  'systemd/user',
  name || '',
)
const serverFile = join(
  process.env.OTHRYS_HOME,
  'server.json',
)

// As systemd does, returns only once the server's process has ended.
const stopServer = async () => {
  const { pid } = JSON.parse(readFileSync(
    serverFile,
    'utf8',
  ))
  process.kill(
    pid,
    'SIGTERM',
  )
  await until({
    what: 'the service to stop',
    check: () => {
      try {
        process.kill(
          pid,
          0,
        )

        return false
      } catch {
        return true
      }
    },
  })
}

if (action === 'show' && existsSync(join(
  process.env.OTHRYS_HOME,
  'show-properties',
))) {
  console.log(readFileSync(
    join(
      process.env.OTHRYS_HOME,
      'show-properties',
    ),
    'utf8',
  ))
} else if (action === 'show') {
  const unit = readFileSync(
    loaded,
    'utf8',
  )
  const current = readFileSync(
    path,
    'utf8',
  )
  const server = JSON.parse(readFileSync(
    serverFile,
    'utf8',
  ))
  console.log(`FragmentPath=${path}\nNeedDaemonReload=${unit === current ? 'no' : 'yes'}\nDropInPaths=\nMainPID=${server.pid}`)
} else if (action === 'stop') {
  await stopServer()
} else if (action === 'restart' || action === 'start') {
  if (action === 'restart' && existsSync(serverFile)) {
    await stopServer()
  }

  const unit = readFileSync(
    path,
    'utf8',
  )
  const command = /^ExecStart=(.*)$/m.exec(unit)[1]
  const args = [...command.matchAll(/"(?:[^"\\]|\\.)*"/g)].map(match => JSON.parse(match[0]).replaceAll(
    '$$',
    '$',
  )
    .replaceAll(
      '%%',
      '%',
    ))
  const environment = Object.fromEntries([...unit.matchAll(/^Environment=(.*)$/gm)].map(match => {
    const variable = JSON.parse(match[1]).replaceAll(
      '%%',
      '%',
    )
    const split = variable.indexOf('=')

    return [
      variable.slice(
        0,
        split,
      ),
      variable.slice(split + 1),
    ]
  }))
  const child = spawn(
    args[0],
    args.slice(1),
    {
      env: {
        ...process.env,
        ...environment,
      },
      detached: true,
      stdio: 'ignore',
    },
  )
  const proc = join(
    homedir(),
    'proc',
    String(child.pid),
  )
  mkdirSync(
    proc,
    { recursive: true },
  )
  writeRecord({
    file: join(
      proc,
      'cmdline',
    ),
    content: args.join('\0') + '\0',
  })
  writeRecord({
    file: loaded,
    content: unit,
  })
  child.unref()
} else if (action !== 'daemon-reload' && action !== 'enable') {
  process.exit(1)
}
