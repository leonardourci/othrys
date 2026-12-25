// Runs for: apps/server/accounts, apps/server/agents, apps/server/messages, apps/server/workers
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { getPriority } from 'node:os'
import { text } from 'node:stream/consumers'
import { expect, test } from 'vitest'
import { lowerAgentPriority } from '#agents/agent-priority.ts'

const MINIMUM_AGENT_NICE = 10
const RUN_TOOL = `
const { execFileSync } = require('node:child_process')
const tool = execFileSync(process.execPath, ['-p', "require('node:os').getPriority()"])
console.log(JSON.stringify({ agent: require('node:os').getPriority(), tool: Number(tool) }))
`

test(
  'an agent and its tools run at nice 10 or inherit the server’s lower priority',
  async () => {
    const serverNice = getPriority()
    const expectedNice = Math.max(
      MINIMUM_AGENT_NICE,
      serverNice,
    )
    const agent = spawn(
      process.execPath,
      ['-'],
      {
        stdio: [
          'pipe',
          'pipe',
          'inherit',
        ],
      },
    )

    try {
      const closed = once(
        agent,
        'close',
      )
      lowerAgentPriority({ child: agent })
      agent.stdin.end(RUN_TOOL)
      const [
        [status],
        output,
      ] = await Promise.all([
        closed,
        text(agent.stdout),
      ])
      expect(status).toBe(0)
      expect(JSON.parse(output)).toEqual({
        agent: expectedNice,
        tool: expectedNice,
      })
      expect(getPriority()).toBe(serverNice)
    } finally {
      agent.kill()
    }
  },
)
