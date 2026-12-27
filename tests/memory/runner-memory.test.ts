// Runs for: apps/server/agents, apps/server/memory, apps/server/runner, apps/server/titan, apps/server/workers
// Holds: cached worker and Titan memory during disconnected compaction, followed by current changed lines after takeover.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { beforeAll, expect, test } from 'vitest'
import { loadTitan } from '#store/store.ts'
import { memoryFilePath } from '../setup/memory-path.ts'
import { until, type Othrys } from '../setup/othrys.ts'
import { heardWith, letGo, startWithRunnerAgents } from '../setup/runner-agents.ts'

let othrys: Othrys

beforeAll(async () => {
  othrys = await startWithRunnerAgents()
})

function saveMemory({
  file,
  text,
}: {
  file: string
  text: string
}) {
  const path = memoryFilePath({ file })
  mkdirSync(
    dirname(path),
    { recursive: true },
  )
  writeFileSync(
    path,
    text,
  )
}

test(
  'a worker receives its cached memory immediately after compaction while Othrys is away, then only current changes after takeover',
  async () => {
    const titan = await othrys.titan()
    const key = 'memory-away'
    const project = titan.folder({ name: key })
    const file = `projects/${key}.md`
    await titan.owner({
      args: [
        'project',
        'add',
        project,
      ],
    })
    saveMemory({
      file,
      text: 'Project badge is dusk-pine-63.',
    })
    saveMemory({
      file: 'workers.md',
      text: 'Shared transport is a paper boat.',
    })
    saveMemory({
      file: 'owner.md',
      text: 'Owner code is private-slate-17.',
    })
    const brief = 'Recall the project badge after compaction [compact:memory-away]'
    await titan.owner({
      args: [
        'task',
        'create',
        '--key',
        key,
        '--title',
        'Memory through a restart',
        '--project',
        project,
        '--folder',
        project,
        '--brief',
        brief,
        '--harness',
        'codex',
      ],
    })
    const worker = await until({
      what: 'the worker to receive its first memory snapshot',
      check: () => heardWith({ text: brief })[0],
    })
    expect(worker.input.split('Project badge is dusk-pine-63.')).toHaveLength(2)
    expect(worker.input).not.toContain('private-slate-17')

    await othrys.restart({
      restored: titan,
      whileStopped: async () => {
        saveMemory({
          file,
          text: 'Project badge is copper-rain-24.',
        })
        letGo({ hold: 'memory-away' })
        await until({
          what: 'the disconnected worker to recall its last supplied memory without waiting for Othrys',
          check: () => readFileSync(
            worker.transcript,
            'utf8',
          ).includes('Remembered badge: dusk-pine-63.'),
        })
        const injected = readFileSync(
          worker.transcript,
          'utf8',
        ).split('\n')
          .filter(Boolean)
          .map(line => JSON.parse(line) as {
            type: string
            payload?: {
              role?: string
              content?: { text?: string }[]
            }
          })
          .filter(record => record.type === 'response_item' && record.payload?.role === 'developer')
          .flatMap(record => record.payload?.content ?? [])
          .map(part => part.text ?? '')
        expect(injected).toHaveLength(1)
        expect(injected[0]).toContain('Project badge is dusk-pine-63.')
        expect(injected[0]).toContain('Shared transport is a paper boat.')
        expect(injected[0]).not.toContain('copper-rain-24')
        expect(injected[0]).not.toContain('private-slate-17')
      },
    })

    const afterRestart = 'Continue with the current memory'
    await titan.owner({
      args: [
        'send',
        '--task',
        key,
        '--text',
        afterRestart,
      ],
    })
    const changed = await until({
      what: 'the same worker receives the changed lines after takeover',
      check: () => heardWith({ text: afterRestart })[0],
    })
    expect(changed.pid).toBe(worker.pid)
    expect(changed.input).toContain('Removed: Project badge is dusk-pine-63.')
    expect(changed.input).toContain('Added: Project badge is copper-rain-24.')
    expect(changed.input).not.toContain('Shared transport is a paper boat.')
    const task = await titan.task({ key })
    await until({
      what: 'the resumed worker finishes its turn',
      check: () => loadTitan({ titanId: titan.id }).state.cards[task.id]?.sessionActivity === 'finished',
    })
    const unchangedInput = 'Continue once more'
    await titan.owner({
      args: [
        'send',
        '--task',
        key,
        '--text',
        unchangedInput,
      ],
    })
    const unchanged = await until({
      what: 'the unchanged memory is not repeated',
      check: () => heardWith({ text: unchangedInput })[0],
    })
    expect(unchanged.input).not.toContain('Project badge is')
    expect(unchanged.input).not.toContain('Shared transport is')
    await titan.owner({
      args: [
        'outcome',
        key,
        'done',
      ],
    })
  },
)

test(
  'a Titan that compacts while Othrys is away gets its full digest back with the refresh pointers',
  async () => {
    const titan = await othrys.titan()
    saveMemory({
      file: `titans/${titan.id}.md`,
      text: 'Titan badge is soft-larch-38.',
    })
    const text = 'Go on after the compaction [compact:titan-away]'
    await titan.owner({
      args: [
        'titan',
        'send',
        '--text',
        text,
      ],
    })
    const agent = await until({
      what: 'Titan to start its turn',
      check: () => heardWith({ text })[0],
    })

    await othrys.restart({
      restored: titan,
      whileStopped: async () => {
        letGo({ hold: 'titan-away' })
        const restored = await until({
          what: 'the disconnected Titan to receive its last full digest',
          check: () => readFileSync(
            agent.transcript,
            'utf8',
          ).split('\n')
            .find(line => line.includes('"role":"developer"')),
        })
        expect(restored).toContain('Task cards (all open cards):')
        expect(restored).toContain('Titan badge is soft-larch-38.')
        expect(restored).toContain('Refresh: your memory file is')
      },
    })
  },
)

test(
  'a compaction while Othrys is away restores the memory a steering message brought during the same turn',
  async () => {
    const titan = await othrys.titan()
    const key = 'memory-steered'
    const project = titan.folder({ name: key })
    const file = `projects/${key}.md`
    await titan.owner({
      args: [
        'project',
        'add',
        project,
      ],
    })
    saveMemory({
      file,
      text: 'Project badge is plain-oak-11.',
    })
    const brief = 'Recall the steered badge after compaction [compact:memory-steered]'
    await titan.owner({
      args: [
        'task',
        'create',
        '--key',
        key,
        '--title',
        'Steered memory through a restart',
        '--project',
        project,
        '--folder',
        project,
        '--brief',
        brief,
        '--harness',
        'codex',
      ],
    })
    const worker = await until({
      what: 'the worker to start its turn',
      check: () => heardWith({ text: brief })[0],
    })
    saveMemory({
      file,
      text: 'Project badge is bright-ash-52.',
    })
    const steering = 'Use the changed badge in this turn'
    await titan.owner({
      args: [
        'send',
        '--task',
        key,
        '--text',
        steering,
      ],
    })
    const steered = await until({
      what: 'the changed badge to reach the running turn',
      check: () => heardWith({ text: steering })[0],
    })
    expect(steered.input).toContain('Added: Project badge is bright-ash-52.')

    await othrys.restart({
      restored: titan,
      whileStopped: async () => {
        letGo({ hold: key })
        await until({
          what: 'the disconnected worker to recall the steered memory',
          check: () => readFileSync(
            worker.transcript,
            'utf8',
          ).includes('Remembered badge: bright-ash-52.'),
        })
      },
    })
    await titan.owner({
      args: [
        'outcome',
        key,
        'done',
      ],
    })
  },
)
