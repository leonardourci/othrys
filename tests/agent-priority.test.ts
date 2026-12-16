import { spawn } from 'node:child_process'
import { getPriority } from 'node:os'
import { expect, test } from 'vitest'
import { lowerAgentPriority } from '#workers/agent-priority.ts'

const NICE = 10
// The child starts its own child after the priority is lowered, as an agent starts its tools.
const AGENT = `
const { spawn } = require('node:child_process')
setTimeout(() => {
  const tool = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 20000)'], { stdio: 'ignore' })
  console.log(tool.pid)
}, 500)
setTimeout(() => {}, 20000)
`

test(
  'an agent process and the tools it starts run at a lower priority than the server',
  async () => {
    const agent = spawn(
      process.execPath,
      [
        '-e',
        AGENT,
      ],
      {
        stdio: [
          'ignore',
          'pipe',
          'ignore',
        ],
      },
    )
    const toolPid = new Promise<number>(resolve => {
      agent.stdout.once(
        'data',
        data => resolve(Number(String(data).trim())),
      )
    })

    lowerAgentPriority({ child: agent })
    const tool = await toolPid

    try {
      expect(getPriority()).toBeLessThan(NICE)
      expect(getPriority(agent.pid!)).toBe(NICE)
      expect(getPriority(tool)).toBe(NICE)
    } finally {
      agent.kill()
      process.kill(
        tool,
        'SIGKILL',
      )
    }
  },
)
