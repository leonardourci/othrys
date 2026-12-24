import { setTimeout as delay } from 'node:timers/promises'
import { background } from '#core/background.ts'
import { loadTitan } from '#core/store.ts'
import { TITAN_CARD } from '#titan/identity.ts'
import { titanNotice } from '#titan/settings-notice.ts'
import type { ProcessEnd } from './provider.ts'

// One stop reaches its agents seconds apart on a busy computer: 3 seconds for ten of them on 2026-12-24.
const TOGETHER_MS = 5000
// Codex closes its output just before its process ends.
const EXIT_MS = 1000
// A program ended by a signal it handles exits with 128 plus the signal.
const SIGNAL_EXIT = 128

interface EndedAgent {
  titanId: string
  task: string
  // A stopping server leaves the turn open, and its next start resumes it.
  closing(): boolean
  // Only an agent that was working has a turn to go on with, or to end as failed.
  cutTurn?: {
    resume(): Promise<void>
    fail(): Promise<void>
  }
}

let ended: EndedAgent[] = []
let timer: NodeJS.Timeout | undefined

const crashed = ({
  code,
  signal,
}: ProcessEnd) => signal === null && code !== null && code > 0 && code <= SIGNAL_EXIT

async function settle(): Promise<void> {
  const agents = ended.filter(agent => !agent.closing())
  ended = []
  const working = agents.flatMap(({ cutTurn }) => cutTurn ?? [])

  if (agents.length === 1 || !working.length) {
    await Promise.all(working.map(turn => turn.fail()))

    return
  }

  const at = new Date().toISOString()

  for (const titanId of new Set(agents.map(agent => agent.titanId))) {
    const own = agents.filter(agent => agent.titanId === titanId)
    const { cards } = loadTitan({ titanId }).state
    const names = own.map(({ task }) => task === TITAN_CARD ? 'Titan' : cards[task]?.title ?? task)
    await titanNotice({
      titanId,
      id: `outside-stop:${at}`,
      at,
      text: `Something outside Othrys stopped ${agents.length} agents at once, here ${names.join(', ')}. The ones that were working go on by themselves.`,
      multiline: true,
    })
  }

  await Promise.all(working.map(turn => turn.resume()))
}

// An agent's process ended and Othrys did not end it. One alone failed; several within moments were stopped together.
export async function agentEnded({
  processEnd,
  ...agent
}: EndedAgent & { processEnd: Promise<ProcessEnd> }): Promise<void> {
  const end = await Promise.race([
    processEnd,
    delay(EXIT_MS),
  ])

  if (!end || crashed(end)) {
    await agent.cutTurn?.fail()

    return
  }

  ended.push(agent)
  clearTimeout(timer)
  timer = setTimeout(
    () => background({
      name: 'agents stopped together',
      run: settle,
    }),
    TOGETHER_MS,
  ).unref()
}
