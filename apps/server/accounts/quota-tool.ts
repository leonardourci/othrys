import { findProgram } from '#app/find-program.ts'
import { runProcess } from '#app/run-process.ts'
import { TitanError } from '#store/errors.ts'

const TOOL = 'quota-axi'
const CHECK_TIMEOUT_MS = 15_000
const CHANGE_TIMEOUT_MS = 5 * 60_000

export type ToolOffer = { installed: false } | {
  installed: true
  current: string
  latest: string
}

const field = ({
  text,
  name,
}: {
  text: string
  name: string
}) => new RegExp(
  `^ *${name}: "?(.+?)"?$`,
  'm',
).exec(text)?.[1]

const installed = () => findProgram({ command: TOOL }) !== undefined

export async function readToolOffer(): Promise<ToolOffer | undefined> {
  if (!installed()) {
    return { installed: false }
  }

  const { stdout } = await runProcess({
    command: TOOL,
    args: [
      'update',
      '--check',
    ],
    timeout: CHECK_TIMEOUT_MS,
    cacheMs: 0,
  })
  const current = field({
    text: stdout,
    name: 'current',
  })
  const latest = field({
    text: stdout,
    name: 'latest',
  })
  const available = field({
    text: stdout,
    name: 'available',
  }) === 'true'

  return available && current && latest ? {
    installed: true,
    current,
    latest,
  } : undefined
}

async function installTool(): Promise<void> {
  if (!findProgram({ command: 'npm' })) {
    throw new TitanError({
      code: 'UNAVAILABLE',
      message: `${TOOL} needs npm, which is not installed here`,
      help: ['Install Node.js (https://nodejs.org), then try again'],
    })
  }

  const {
    status,
    stderr,
  } = await runProcess({
    command: 'npm',
    args: [
      'install',
      '-g',
      TOOL,
    ],
    timeout: CHANGE_TIMEOUT_MS,
    cacheMs: 0,
  })

  if (status === 0 && installed()) {
    return
  }

  const code = /^npm error code (\S+)$/m.exec(stderr)?.[1]

  throw new TitanError({
    code: 'UNAVAILABLE',
    message: status === 0
      ? `npm installed ${TOOL} in a folder that is not on PATH`
      : `npm could not install ${TOOL}${code ? ` (${code})` : ''}`,
    help: [`Run \`npm install -g ${TOOL}\` in a terminal to see why`],
  })
}

async function updateTool(): Promise<void> {
  const {
    status,
    stdout,
  } = await runProcess({
    command: TOOL,
    args: ['update'],
    timeout: CHANGE_TIMEOUT_MS,
    cacheMs: 0,
  })
  const reason = field({
    text: stdout,
    name: 'error',
  })
  const left = await readToolOffer()

  if (status === 0 && !left) {
    return
  }

  const version = left?.installed ? left.current : 'its old version'

  throw new TitanError({
    code: 'UNAVAILABLE',
    message: reason ?? `${TOOL} is still at ${version}`,
    help: [`Run \`${TOOL} update\` in a terminal to see why`],
  })
}

export const installOrUpdateTool = (): Promise<void> => installed() ? updateTool() : installTool()
