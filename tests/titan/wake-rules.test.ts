// Runs for: apps/server/titan, apps/server/setup, skills
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeAll, expect, onTestFinished, test } from 'vitest'
import { editSettings, savedSettings } from '../setup/settings-file.ts'
import { startOthrys, until, type Othrys } from '../setup/othrys.ts'
import { workerLine } from '../setup/worker-log.ts'

const REPORT = 'The synthetic export is ready'
const FIXED_RULES = /Reply rules|A task's current state is in|stay pending|Keep record IDs|Items stay open/
const RULES_IN_CONTRACT = [
  'Answer worker messages that standing preferences already settle.',
  'Run `othrys titan processed <id>... --titan <id>`',
  '`projects/ideas/tasks/<task>/`',
]
let othrys: Othrys

beforeAll(async () => {
  othrys = await startOthrys()
})

test.for([
  { harness: 'claude' },
  { harness: 'codex' },
  { harness: 'pi' },
] as const)(
  'a Titan on $harness has the standing rules once, in its AGENTS.md, and a wake carries only the report',
  async ({ harness }) => {
    const titan = await othrys.titan()
    const saved = savedSettings()
    onTestFinished(() => editSettings({
      change: ({ document }) => {
        document.accounts = saved.accounts
        document.dispatch.levels = saved.dispatch.levels
      },
    }))

    if (harness === 'pi') {
      await titan.owner({
        args: [
          'account',
          'set',
          'pi:test',
          '--provider',
          'pi',
          '--folder',
          process.env.PI_CODING_AGENT_DIR!,
        ],
      })
    }

    await titan.startTask({ key: `export-${harness}` })
    const page = await titan.page()
    onTestFinished(() => page.close())
    await page.send({
      name: 'titan-agent',
      args: [JSON.stringify({ harness })],
    })
    await titan.owner({
      args: [
        'send',
        '--text',
        'Watch the export',
      ],
    })
    await workerLine({
      titan,
      key: `export-${harness}`,
      line: `reply: ${REPORT}`,
    })
    const session = await until({
      what: 'the report to wake Titan',
      check: () => othrys[harness].sessions.find(session => session.env.OTHRYS_TITAN === titan.id
        && session.env.OTHRYS_ACTOR === 'titan'
        && session.received.some(input => input.includes(REPORT))),
    })
    const heard = session.received.join('\n')
    const contract = readFileSync(
      join(
        session.cwd,
        'AGENTS.md',
      ),
      'utf8',
    )

    expect(heard).toContain('record "')
    expect(heard).not.toMatch(FIXED_RULES)

    for (const rule of RULES_IN_CONTRACT) {
      expect(contract.split(rule)).toHaveLength(2)
      expect(heard).not.toContain(rule)
    }
  },
)
