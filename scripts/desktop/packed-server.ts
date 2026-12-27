import { execFileSync } from 'node:child_process'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import assert from 'node:assert/strict'

const COMMAND_TIMEOUT_MS = 30_000
const RUNNER_PROOF_TIMEOUT_MS = 30_000
const POLL_MS = 500

export interface PackedServer {
  program: string
  folder: string
  home: string
}

export const packedCommand = ({
  server,
  args,
}: {
  server: PackedServer
  args: string[]
}) => ({
  args: [
    join(
      server.folder,
      'dist/cli/othrys.js',
    ),
    ...args,
  ],
  env: {
    ...process.env,
    ELECTRON_RUN_AS_NODE: '1',
    OTHRYS_HOME: server.home,
  },
})

export function packedOthrys({
  server,
  args,
}: {
  server: PackedServer
  args: string[]
}) {
  const command = packedCommand({
    server,
    args,
  })

  return execFileSync(
    server.program,
    command.args,
    {
      env: command.env,
      encoding: 'utf8',
      timeout: COMMAND_TIMEOUT_MS,
    },
  )
}

export async function proveRunnerUsesAppProgram({ server }: { server: PackedServer }) {
  const path = join(
    server.home,
    'settings.json',
  )
  const proof = join(
    server.home,
    'runner-proof.txt',
  )
  const settings = JSON.parse(await readFile(
    path,
    'utf8',
  )) as Record<string, Record<string, unknown>>
  await writeFile(
    path,
    JSON.stringify({
      ...settings,
      accounts: {},
      dispatch: {
        ...settings.dispatch,
        main: undefined,
        default: [
          {
            harness: 'agent',
            account: 'agent:parent',
            model: 'any',
          },
        ],
      },
      global: {
        ...settings.global,
        agents: {
          parent: {
            label: 'Parent',
            command: [
              '/bin/sh',
              '-c',
              `cat > /dev/null; ps -ww -o args= -p $PPID > "${proof}"; echo Done`,
            ],
            models: ['any'],
          },
        },
      },
    }),
  )
  packedOthrys({
    server,
    args: [
      'send',
      '--text',
      'Say who runs you',
    ],
  })
  const deadline = Date.now() + RUNNER_PROOF_TIMEOUT_MS
  let parent = ''

  while (!parent && Date.now() < deadline) {
    await new Promise(resolve => setTimeout(
      resolve,
      POLL_MS,
    ))
    parent = await readFile(
      proof,
      'utf8',
    ).catch(() => '')
  }

  assert(
    parent.startsWith(`${server.program} `) && parent.includes('runner/program.js --version'),
    `The agent does not run in the runner under ${server.program}, but under: ${parent || 'nothing'}`,
  )
  console.log(`Verified an agent in the runner: ${parent.trim()}`)
}
