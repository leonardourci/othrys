import { getPriority, setPriority } from 'node:os'
import type { ChildProcess } from 'node:child_process'
import { log } from '#core/diagnostics.ts'

// Children inherit their parent's priority, so every build and test an agent runs yields to the server.
const AGENT_NICE = 10

export function lowerAgentPriority({ child }: { child: ChildProcess }) {
  if (child.pid === undefined) {
    return
  }

  try {
    setPriority(
      child.pid,
      Math.max(
        AGENT_NICE,
        getPriority(),
      ),
    )
  } catch (error) {
    log({
      level: 'warn',
      operation: 'agent.priority',
      error,
    })
  }
}
