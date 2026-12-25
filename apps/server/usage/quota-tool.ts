import { runProcess } from '#core/run-process.ts'
import { TitanError } from '#store/errors.ts'

const TOOL = 'quota-axi'
const CHECK_TIMEOUT_MS = 15_000
const UPDATE_TIMEOUT_MS = 5 * 60_000

export interface ToolUpdate {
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

export async function readToolUpdate(): Promise<ToolUpdate | undefined> {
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
    current,
    latest,
  } : undefined
}

export async function runToolUpdate(): Promise<void> {
  const {
    status,
    stdout,
  } = await runProcess({
    command: TOOL,
    args: ['update'],
    timeout: UPDATE_TIMEOUT_MS,
    cacheMs: 0,
  })
  const reason = field({
    text: stdout,
    name: 'error',
  })
  const left = await readToolUpdate()

  if (status === 0 && !left) {
    return
  }

  throw new TitanError({
    code: 'UNAVAILABLE',
    message: reason ?? `${TOOL} is still at ${left?.current ?? 'its old version'}`,
    help: [`Run \`${TOOL} update\` in a terminal to see why`],
  })
}
