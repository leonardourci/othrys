import { taskFolder } from './setup/task-folder.ts'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, onTestFinished, test, vi } from 'vitest'
import { nativeHome } from '#core/native-home.ts'
import * as stateFile from '#tasks/state-file.ts'
import { startOthrys } from './setup/othrys.ts'

test(
  'commits that save nothing share one state.md pass and a saving commit writes at once',
  async () => {
    const app = await startOthrys()
    const titan = await app.titan()
    const created = await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--title',
        'Burst',
      ],
    })
    const path = join(
      taskFolder({
        home: process.env.OTHRYS_HOME!,
        task: created.card.id as string,
      }),
      'state.md',
    )
    const spy = vi.spyOn(
      stateFile,
      'writeTaskStates',
    )
    onTestFinished(() => spy.mockRestore())
    const home = nativeHome()

    for (let burst = 0; burst < 20; burst += 1) {
      home.scheduleTaskStates({ titan: titan.id })
    }

    expect(spy).not.toHaveBeenCalled()
    await new Promise(resolve => setTimeout(
      resolve,
      1500,
    ))
    expect(spy.mock.calls.length).toBeGreaterThan(0)
    expect(spy.mock.calls.length).toBeLessThanOrEqual(2)

    await titan.owner({
      args: [
        'task',
        'rename',
        created.card.id as string,
        '--title',
        'Burst renamed',
      ],
    })
    expect(readFileSync(
      path,
      'utf8',
    )).toContain('Burst renamed')
  },
)
