import { setTimeout as delay } from 'node:timers/promises'
import { background } from '#core/background.ts'
import { loadTitan } from '#core/store.ts'
import { TITAN_CARD } from '#titan/identity.ts'
import { titanNotice } from '#titan/settings-notice.ts'
import type { ProcessEnd } from '#agents/provider.ts'

// One stop reaches its agents seconds apart on a busy computer: 3 seconds for ten of them on 2026-12-24.
const TOGETHER_MS = 5000
// A program that handles a signal exits with 128 plus the signal, except Codex, which exits with 0.
const SIGNAL_EXIT = 128

interface EndedAgent {
  titanId: string
  task: string
  // A stopping server leaves the turn open, and its next start resumes it.
  closing(): boolean
  // Only an agent that was working has a turn to go on with.
  cutTurn?: {
    resume(): Promise<void>
    fail(): Promise<void>
  }
}

let ended: EndedAgent[] = []
let timer: NodeJS.Timeout | undefined

function announce({ agents }: { agents: EndedAgent[] }): void {
  const at = new Date().toISOString()

  for (const titanId of new Set(agents.map(agent => agent.titanId))) {
    const own = agents.filter(agent => agent.titanId === titanId)
    background({
      name: 'outside stop notice',
      context: { titanId },
      run: async () => {
        const { cards } = loadTitan({ titanId }).state
        const names = own.map(({ task }) => task === TITAN_CARD ? 'Titan' : cards[task]?.title ?? task)

        await titanNotice({
          titanId,
          id: `outside-stop:${at}`,
          at,
          text: `Something outside Othrys stopped several agents at once, here ${names.join(', ')}. The ones that were working go on by themselves.`,
          multiline: true,
        })
      },
    })
  }
}

const crashed = ({
  code,
  signal,
}: ProcessEnd) => signal === null && code !== null && code > 0 && code <= SIGNAL_EXIT

function settle(): void {
  const agents = ended.filter(agent => !agent.closing())
  ended = []
  const working = agents.flatMap(({ cutTurn }) => cutTurn ?? [])
  const together = agents.length > 1 && working.length > 0

  if (together) {
    announce({ agents })
  }

  for (const turn of working) {
    background({
      name: together ? 'agent resume' : 'agent failure',
      run: together ? turn.resume : turn.fail,
    })
  }
}

// One agent alone failed; several within moments were stopped together.
export async function agentEnded({
  processEnd,
  ...agent
}: EndedAgent & { processEnd: Promise<ProcessEnd> }): Promise<void> {
  const end = await Promise.race([
    processEnd,
    delay(TOGETHER_MS),
  ])

  if (!end || crashed(end)) {
    await agent.cutTurn?.fail()

    return
  }

  ended.push(agent)
  clearTimeout(timer)
  timer = setTimeout(
    settle,
    TOGETHER_MS,
  ).unref()
}
