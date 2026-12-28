// Runs for: apps/server/chat, apps/server/messages, apps/server/workers, apps/web/src/chat
import { beforeAll, expect, test } from 'vitest'
import { commentReply } from '#web-chat/chat.ts'
import type { ThreadPage } from '#chat/transcripts-read.ts'
import { buildBaselineServer, withBaselineServer } from '../setup/baseline-server.ts'
import { openPage } from '../setup/page-socket.ts'
import { startOthrys, until, type Othrys } from '../setup/othrys.ts'

// The last release of the page and server before agents stopped reading comment ids.
const BEFORE = '4c58a0b9b'
let othrys: Othrys

beforeAll(async () => {
  othrys = await startOthrys()
})

// A comment as that version's page sent it.
const older = ({
  words,
  id,
}: {
  words: string
  id: string
}) => `## Comments on your reply from 2026-12-20T10:00:00.000Z

Put each answer below its note link.

### Comment 1
Note reference: {"id":"${id}","block":2,"offset":5}
[Your note on “The old price”](othrys-note:${id})
> The old price

${words}`

const newer = ({
  words,
  id,
}: {
  words: string
  id: string
}) => commentReply({
  draft: '',
  comments: [
    {
      id,
      messageId: 'answer',
      at: '2026-12-21T10:00:00.000Z',
      block: 3,
      offset: 7,
      quote: 'The new price',
      text: words,
    },
  ],
})

test(
  'comments keep their places when Othrys goes back one version and forward again',
  async () => {
    const cli = await buildBaselineServer({ commit: BEFORE })
    const titan = await othrys.titan()
    const { worker } = await titan.startTask({ key: 'places' })
    const { id } = await titan.task({ key: 'places' })
    const saved = {
      titan: newer({
        words: 'Written now to Titan.',
        id: 'new-titan',
      }),
      task: newer({
        words: 'Written now to the task.',
        id: 'new-task',
      }),
      olderTitan: older({
        words: 'Written before to Titan.',
        id: 'old-titan',
      }),
      olderTask: older({
        words: 'Written before to the task.',
        id: 'old-task',
      }),
    }
    const send = ({
      run,
      titanText,
      taskText,
      titanFlag = [],
    }: {
      titanFlag?: string[]
      run({ args }: { args: string[] }): Promise<unknown>
      titanText: string
      taskText: string
    }) => Promise.all([
      run({
        args: [
          'send',
          '--text',
          titanText,
          ...titanFlag,
        ],
      }),
      run({
        args: [
          'task',
          'send',
          id,
          '--harness',
          'claude',
          '--text',
          taskText,
        ],
      }),
    ])
    // `titan.owner` names the Titan itself.
    const owner = ({ args }: { args: string[] }) => titan.owner({ args })

    await send({
      run: owner,
      titanText: saved.titan,
      taskText: saved.task,
    })
    await until({
      what: 'the worker to read the task comment',
      check: () => worker.received.some(input => input.includes('Written now to the task.')),
    })
    await titan.owner({ args: ['pause'] })

    const shown = async ({ port }: { port: number }) => {
      const page = await openPage({
        port,
        titanId: titan.id,
      })
      const texts: string[] = []

      for (const card of [
        '$titan',
        id,
      ]) {
        const { thread } = await page.send({
          name: 'thread',
          args: [card],
        }) as unknown as { thread: ThreadPage }
        texts.push(...[
          ...thread.entries,
          ...thread.conversation?.entries ?? [],
        ].map(entry => entry.text))
      }

      await page.close()

      return texts
    }

    await othrys.restart({
      whileStopped: () => withBaselineServer({
        cli,
        work: async ({
          run,
          port,
        }) => {
          expect(await shown({ port })).toEqual(expect.arrayContaining([
            saved.titan,
            saved.task,
          ]))
          await send({
            run,
            titanFlag: [
              '--titan',
              titan.id,
            ],
            titanText: saved.olderTitan,
            taskText: saved.olderTask,
          })
        },
      }),
    })

    const after = await shown({ port: othrys.port() })

    expect(after).toEqual(expect.arrayContaining(Object.values(saved)))
  },
)
