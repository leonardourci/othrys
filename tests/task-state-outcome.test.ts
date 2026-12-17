import { taskFolder } from './setup/task-folder.ts'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'vitest'
import { startOthrys, until } from './setup/othrys.ts'

test(
  'state.md shows the outcome once the worker that was still running when it was set has finished',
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

    await until({
      what: 'state.md to show the outcome while the worker still runs',
      check: () => readFileSync(
        path,
        'utf8',
      ).includes('\n- outcome: done'),
    })
    turn.release()
    await until({
      what: 'the worker to finish',
      check: () => worker.answered === 2,
    })
    await until({
      what: 'state.md to show the finished task',
      check: () => readFileSync(
        path,
        'utf8',
      ).split('\n')[2].includes(' · done · '),
    })
  },
)
