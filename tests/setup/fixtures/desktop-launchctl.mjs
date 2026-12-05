import { spawn } from 'node:child_process'
import { readFileSync, realpathSync, writeFileSync } from 'node:fs'

const loadedPath = process.env.OTHRYS_HOME + '/desktop-loaded-job'

if (process.argv[2] === 'print') {
  process.stdout.write(readFileSync(
    loadedPath,
    'utf8',
  ))
  process.exit(0)
}

if (process.argv[2] === 'bootout') {
  const info = JSON.parse(readFileSync(
    process.env.OTHRYS_HOME + '/server.json',
    'utf8',
  ))
  writeFileSync(
    process.env.OTHRYS_HOME + '/desktop-stopped',
    'yes',
  )
  process.kill(
    info.pid,
    'SIGTERM',
  )
  process.exit(0)
}

if (process.argv[2] !== 'bootstrap') {
  process.exit(1)
}

const plist = readFileSync(
  process.argv[4],
  'utf8',
)
const xml = /<key>ProgramArguments<\/key><array>(.*?)<\/array>/.exec(plist)[1]
const args = [...xml.matchAll(/<string>(.*?)<\/string>/g)].map(match => match[1]
  .replaceAll(
    '&apos;',
    "'",
  )
  .replaceAll(
    '&quot;',
    '"',
  )
  .replaceAll(
    '&gt;',
    '>',
  )
  .replaceAll(
    '&lt;',
    '<',
  )
  .replaceAll(
    '&amp;',
    '&',
  ))
const child = spawn(
  args[0],
  args.slice(1),
  {
    env: {
      ...process.env,
      OTHRYS_SERVICE_ROLE: 'application',
    },
    stdio: 'ignore',
    detached: true,
  },
)
writeFileSync(
  loadedPath,
  `\tpath = ${realpathSync(process.argv[4])}\n\targuments = {\n${args.map(arg => `\t\t${arg}`).join('\n')}\n\t}\n`,
)
child.unref()
