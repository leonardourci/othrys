import { homedir } from 'node:os'
import { delimiter, join } from 'node:path'
import { discoverAgents } from '#agents/discovery.ts'
import { runProcess } from '#app/run-process.ts'
import { addShellPath } from '#app/shell-path.ts'
import { TitanError } from '#store/errors.ts'
import { canRun } from './agent-action.ts'

const ACTION_TIMEOUT_MS = 10 * 60_000

const DONE: Record<string, string> = {
  'install': 'installed',
  'sign-in': 'signed in',
}

interface ActionRequest {
  id: string
  type: string
  account?: string
}

async function run({
  id,
  type,
  account,
}: ActionRequest): Promise<void> {
  const agents = (await discoverAgents())
    .filter(agent => agent.id === id && (account === undefined || agent.account === account))
  const [action] = agents.flatMap(({ actions }) => actions)
    .filter(action => action.type === type && canRun(action))
  const label = agents[0]?.label ?? id

  if (!action) {
    throw new TitanError({
      code: 'NOT_FOUND',
      message: `${label} has nothing to ${type === 'install' ? 'install' : 'sign in to'} now`,
      help: ['Run `othrys agents` to see each agent and what it offers'],
    })
  }

  const { status } = await runProcess({
    command: '/bin/sh',
    args: [
      '-c',
      action.command,
    ],
    timeout: ACTION_TIMEOUT_MS,
    cacheMs: 0,
  })

  if (status !== 0) {
    throw new TitanError({
      code: 'UNAVAILABLE',
      message: `${label} could not be ${DONE[type]}`,
      help: [`Run \`${action.command}\` in a terminal to see why`],
    })
  }

  // Installers put their program where the next terminal finds it.
  process.env.PATH = [
    process.env.PATH,
    join(
      homedir(),
      '.local/bin',
    ),
  ].filter(Boolean).join(delimiter)
  await addShellPath()
}

const running = new Map<string, Promise<void>>()

// The caller names only the agent, its account and the type; what runs is the command that discovery lists for them.
// Two presses, or two open pages, share one run.
export function runAgentAction({
  id,
  type,
  account,
}: ActionRequest): Promise<void> {
  const key = [
    id,
    type,
    account,
  ].join(' ')
  const started = running.get(key) ?? run({
    id,
    type,
    account,
  }).finally(() => running.delete(key))
  running.set(
    key,
    started,
  )

  return started
}
