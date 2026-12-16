import { taskFolder } from './setup/task-folder.ts'
import { chmodSync, readFileSync, statSync, writeFileSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { startOthrys } from './setup/othrys.ts'

test(
  'restart keeps unchanged derived task files and repairs stale, missing or unreadable ones',
  async () => {
    const app = await startOthrys()
    const titan = await app.titan()
    const paths: string[] = []

    for (const title of [
      'Unchanged task',
      'Stale task �',
      'Missing task',
      'Unreadable task',
    ]) {
      const created = await titan.owner({
        args: [
          'task',
          'create',
          '--no-start',
          '--title',
          title,
        ],
      })
      paths.push(join(
        taskFolder({
          home: process.env.OTHRYS_HOME!,
          task: created.card.id as string,
        }),
        'state.md',
      ))
    }

    const contents = paths.map(path => readFileSync(path))
    const inode = statSync(paths[0]).ino
    await app.restart({
      whileStopped: () => {
        const [
          before,
          ...after
        ] = contents[1].toString('utf8').split('�')
        writeFileSync(
          paths[1],
          Buffer.concat([
            Buffer.from(before),
            Buffer.from([0xff]),
            Buffer.from(after.join('�')),
          ]),
        )
        unlinkSync(paths[2])
        chmodSync(
          paths[3],
          0,
        )
      },
    })
    expect(statSync(paths[0]).ino).toBe(inode)
    expect(paths.map(path => readFileSync(path))).toEqual(contents)
  },
)
