import { taskFolder } from './setup/task-folder.ts'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'vitest'
import { startOthrys, until } from './setup/othrys.ts'

test(
  'state.md names the outcome while the worker still runs, and its header reads done once the worker finishes',
  async () => {
    const app = await startOthrys()
    const titan = await app.titan()
    const { worker } = await titan.startTask({ key: 'finishing' })
    const turn = app.claude.plan({
      titan: titan.id,
      reply: 'Wrapped up.',
      hold: true,
    })
    await titan.owner({
      args: [
        'task',
        'send',
        'finishing',
        '--text',
        'wrap up',
        '--harness',
        'claude',
      ],
    })
    await until({
      what: 'the worker to take the message',
      check: () => worker.received.length === 2,
    })
    await titan.owner({
      args: [
        'outcome',
        'finishing',
        'done',
      ],
    })
    const task = await titan.task({ key: 'finishing' })
    const path = join(
      taskFolder({ task: task.id }),
      'state.md',
    )

    const readState = () => {
      const lines = readFileSync(
        path,
        'utf8',
      ).split('\n')

      return {
        header: lines.find(line => line.startsWith(`- ${task.id} · `)),
        outcome: lines.find(line => line.startsWith('- outcome: ')),
      }
    }

    await until({
      what: 'state.md to show the outcome while the worker still runs',
      check: () => {
        const state = readState()
        const running = state.header?.includes(' · running · ')

        return running && state.outcome === '- outcome: done'
      },
    })
    turn.release()
    await until({
      what: 'the worker to finish',
      check: () => worker.answered === 2,
    })
    await until({
      what: 'state.md to show the finished task',
      check: () => readState().header?.includes(' · done · '),
    })
  },
)
