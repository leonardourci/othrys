// Runs for: apps/server/documents, apps/server/messages, apps/server/store/paths.ts, apps/server/tasks/delivery
// Holds: which paths a worker's link line may name, and what a refused one leaves as it was.
import { join } from 'node:path'
import { beforeAll, expect, test } from 'vitest'
import { othrysHome } from '#store/paths.ts'
import { startOthrys, type Othrys } from '../setup/othrys.ts'
import { taskFolder } from '../setup/task-folder.ts'
import { workerLine } from '../setup/worker-log.ts'

let othrys: Othrys

beforeAll(async () => {
  othrys = await startOthrys()
})

test(
  'a document in documents/ or in the task\'s own folder becomes a link of its card, once, however its path is written',
  async () => {
    const titan = await othrys.titan()
    const key = 'plans'
    await titan.startTask({ key })
    const { id } = await titan.task({ key })
    const inOwnFolder = join(
      taskFolder({ task: id }),
      'documents',
      'notes.html',
    )

    for (const line of [
      'link: documents/plan.md The plan',
      `link: ${join(
        othrysHome(),
        'documents',
        'plan.md',
      )} The plan`,
      `link: ${inOwnFolder}`,
      'link: https://example.com/preview Preview',
    ]) {
      await workerLine({
        titan,
        key,
        line,
      })
    }

    const { links } = await workerLine({
      titan,
      key,
      line: 'done: written',
    })
    expect(links).toEqual([
      expect.objectContaining({
        kind: 'document',
        url: 'documents/plan.md',
        title: 'The plan',
      }),
      expect.objectContaining({
        kind: 'document',
        url: `tasks/${id}/documents/notes.html`,
      }),
      expect.objectContaining({
        kind: 'url',
        url: 'https://example.com/preview',
      }),
    ])
  },
)

test(
  'a link that cannot be added says why and leaves what the worker last said, and the next line is read as usual',
  async () => {
    const titan = await othrys.titan()
    const key = 'refused'
    await titan.startTask({ key })
    const { id } = await titan.task({ key })
    const other = await titan.startTask({ key: 'neighbor' })
    expect(other.worker).toBeDefined()
    const { id: neighbor } = await titan.task({ key: 'neighbor' })
    await workerLine({
      titan,
      key,
      line: 'waiting: the review of the plan',
    })
    const refused = [
      '/etc/hosts.md',
      'documents/../settings.md',
      'documents/table.csv',
      join(
        taskFolder({ task: neighbor }),
        'documents',
        'plan.md',
      ),
      'javascript:alert(1)',
    ]

    for (const path of refused) {
      const task = await workerLine({
        titan,
        key,
        line: `link: ${path} Wrong`,
      })
      expect(task.links).toEqual([])
      expect(task.workerLog.latest).toMatchObject({
        code: 'waiting',
        text: 'the review of the plan',
      })
    }

    expect((await titan.task({ key })).latest).toBe('the review of the plan')
    const { events } = await titan.owner({
      args: [
        'history',
        id,
        '--limit',
        '100',
      ],
    }) as {
      events: {
        type: string
        data?: { text?: string }
      }[]
    }
    const reasons = events.filter(event => event.type === 'task.worker-line')
      .flatMap(event => event.data?.text?.startsWith('Link not added: ') ? [event.data.text] : [])
    expect(reasons).toHaveLength(refused.length)
    expect(reasons.join('\n')).toContain('/etc/hosts.md Wrong. Reason: only an .md or .html file in documents/')

    expect((await workerLine({
      titan,
      key,
      line: 'done: reviewed',
    })).workerLog.latest).toMatchObject({
      code: 'done',
      text: 'reviewed',
    })
  },
)

test(
  'the link command takes the same document paths and names the reason for any other',
  async () => {
    const titan = await othrys.titan()
    const key = 'by-command'
    await titan.startTask({ key })
    const link = ({ url }: { url: string }) => [
      'link',
      key,
      '--url',
      url,
      '--title',
      'The plan',
    ]
    await titan.owner({
      args: link({
        url: join(
          othrysHome(),
          'documents',
          'plan.md',
        ),
      }),
    })
    const refused = await titan.ownerRefused({ args: link({ url: '/etc/hosts.md' }) })
    expect(refused.error).toContain('only an .md or .html file in documents/')
    const { task } = await titan.owner({
      args: [
        'task',
        'show',
        key,
        '--full',
      ],
    })
    expect(task.links).toEqual([
      expect.objectContaining({
        kind: 'document',
        url: 'documents/plan.md',
      }),
    ])
  },
)
