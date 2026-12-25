import { getPriority, setPriority } from 'node:os'
import type { ChildProcess } from 'node:child_process'
import { log } from '#diagnostics/diagnostics.ts'

const MINIMUM_AGENT_NICE = 10

export function lowerAgentPriority({ child }: { child: ChildProcess }) {
  if (child.pid === undefined) {
    return
  }

  try {
    const agentNice = Math.max(
      MINIMUM_AGENT_NICE,
      getPriority(),
    )
    setPriority(
      child.pid,
      agentNice,
    )
  } catch (error) {
    log({
      level: 'warn',
      operation: 'agent.priority',
      error,
    })
  }
}
