// Runs for: apps/server/titan, apps/server/messages, apps/server/drawings, apps/server/routine-helper, apps/server/tasks
// Holds: what a Titan hears of its cards. A card that needs the owner and a new drawing wake it once with nothing to process, decisions, learnings and what is left to do come with its next turn, and progress notes, the owner's words to a worker and news the owner already dealt with never reach it.
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeAll, expect, onTestFinished, test } from 'vitest'
import { loadTitan } from '#store/store.ts'
import { startOthrys, until, type AgentSession, type Othrys, type Titan } from '../setup/othrys.ts'
import { workerLine } from '../setup/worker-log.ts'
import { commentReply } from '#web-chat/chat.ts'

let othrys: Othrys

beforeAll(async () => {
  othrys = await startOthrys()
})

const heard = ({ titan }: { titan: Titan }) => othrys.claude.sessions
  .filter(session => session.env.OTHRYS_TITAN === titan.id && session.env.OTHRYS_ACTOR === 'titan')
  .flatMap(session => session.received)

const idle = ({
  titan,
  main,
}: {
  titan: Titan
  main: AgentSession
}) => until({
  what: 'Titan to finish its turn',
  check: () => main.answered === main.received.length
    && loadTitan({ titanId: titan.id }).state.cards.$titan?.activity !== 'working',
})

const waitingUpdates = ({ titan }: { titan: Titan }) =>
  othrys.home().scopes[titan.id]?.queue?.waiting

async function ask({
  titan,
  text,
}: {
  titan: Titan
  text: string
}) {
  const main = await titan.chat({ text })
  await idle({
    titan,
    main,
  })

  return main.received.findLast(input => input.includes(text))!
}

async function watching({ key }: { key: string }) {
  const titan = await othrys.titan()
  const main = await titan.chat({ text: 'Watch the work.' })
  await idle({
    titan,
    main,
  })
  const { worker } = await titan.startTask({ key })
  const { id: task } = await titan.task({ key })

  return {
    titan,
    main,
    worker,
    task,
  }
}

async function holdTitan({
  titan,
  text,
}: {
  titan: Titan
  text: string
}) {
  const held = othrys.claude.plan({
    titan: titan.id,
    text,
    hold: true,
  })
  onTestFinished(held.release)
  await titan.chat({ text })

  return held.release
}

function drawingPage({
  titan,
  name,
}: {
  titan: Titan
  name: string
}) {
  const folder = titan.folder({ name: `drawing-${name}` })
  mkdirSync(
    folder,
    { recursive: true },
  )
  const page = join(
    folder,
    `${name}.html`,
  )

  return ({ body }: { body: string }) => {
    writeFileSync(
      page,
      `<!doctype html><title>Drawing ${name}</title>${body}`,
    )

    return [
      'drawing',
      '--page',
      page,
    ]
  }
}

const newsLines = ({ input }: { input: string }) => {
  const [
    , news = '',
  ] = input.split('News of your cards, for awareness only; nothing to process:\n')

  return news.split('\n</othrys-context>')[0]!.split('\n')
}

test(
  'a card that needs the owner wakes Titan once for each question, with nothing to process and no reminder',
  async () => {
    const {
      titan,
      main,
      task,
    } = await watching({ key: 'needs-owner' })
    const line = 'needs-you: Sign in to the synthetic store'
    await workerLine({
      titan,
      key: task,
      line,
    })
    const wake = await until({
      what: 'Titan to be woken by the card that needs the owner',
      check: () => heard({ titan }).find(input => input.includes(line)),
    })
    expect(wake).toContain('<othrys-wake>')
    expect(newsLines({ input: wake })).toEqual([expect.stringContaining(`(othrys-task:${task}): ${line}`)])
    expect(wake).not.toContain('- record')
    expect(wake).not.toContain('titan processed')
    await idle({
      titan,
      main,
    })
    await workerLine({
      titan,
      key: task,
      line,
    })
    expect(await ask({
      titan,
      text: 'Anything new?',
    })).not.toContain(line)
    const other = 'needs-you: Which synthetic account?'
    await workerLine({
      titan,
      key: task,
      line: other,
    })
    await until({
      what: 'Titan to be woken by the other question',
      check: () => heard({ titan }).some(input => input.includes(other)),
    })
    expect(heard({ titan }).filter(input => input.includes(line))).toHaveLength(1)
  },
)

test(
  'a question and a drawing the owner answered before Titan heard of them are no news',
  async () => {
    const {
      titan,
      main,
      worker,
      task,
    } = await watching({ key: 'answered' })
    const release = await holdTitan({
      titan,
      text: 'Hold while the owner answers.',
    })
    const line = 'needs-you: Which synthetic color?'
    await workerLine({
      titan,
      key: task,
      line,
    })
    await titan.as({ session: worker }).run({
      args: drawingPage({
        titan,
        name: 'answered',
      })({ body: 'one' }),
    })
    await until({
      what: 'the news to wait for Titan',
      check: () => waitingUpdates({ titan })?.length === 2,
    })
    await titan.owner({
      args: [
        'task',
        'send',
        task,
        '--text',
        'Take the blue one',
        '--harness',
        'claude',
      ],
    })
    await until({
      what: 'the worker to get the answer',
      check: () => worker.received.some(input => input.includes('Take the blue one')),
    })
    release()
    await idle({
      titan,
      main,
    })
    const next = await ask({
      titan,
      text: 'Anything new?',
    })
    expect(heard({ titan }).join('\n')).not.toContain(line)
    expect(heard({ titan }).join('\n')).not.toContain('is ready for the owner')
    expect(next).not.toContain('Take the blue one')
  },
)

test(
  'the newest version of a worker\'s drawing wakes Titan, but not one the owner already saw or Titan showed itself',
  async () => {
    const {
      titan,
      main,
      worker,
      task,
    } = await watching({ key: 'draws' })
    const release = await holdTitan({
      titan,
      text: 'Hold while the drawings come.',
    })
    const asWorker = titan.as({ session: worker })
    const fresh = drawingPage({
      titan,
      name: 'fresh',
    })
    const seen = drawingPage({
      titan,
      name: 'seen',
    })
    await asWorker.run({ args: fresh({ body: 'one' }) })
    await asWorker.run({ args: fresh({ body: 'two' }) })
    await asWorker.run({ args: seen({ body: 'one' }) })
    const page = await titan.page()
    onTestFinished(() => page.close())
    await page.send({
      name: 'drawings',
      args: [
        'seen',
        task,
        'seen',
        '1',
      ],
    })
    await titan.as({ session: main }).run({
      args: [
        ...drawingPage({
          titan,
          name: 'own',
        })({ body: 'one' }),
        '--task',
        task,
      ],
    })
    release()
    const wake = await until({
      what: 'Titan to be woken by the drawing',
      check: () => heard({ titan }).find(input => input.includes('is ready for the owner')),
    })
    expect(newsLines({ input: wake })).toEqual([expect.stringContaining('drawing: Drawing fresh, version 2, is ready for the owner')])
    await idle({
      titan,
      main,
    })
    await ask({
      titan,
      text: 'Anything new?',
    })
    expect(heard({ titan }).filter(input => input.includes('is ready for the owner'))).toHaveLength(1)
  },
)

test(
  'decisions, learnings and what is left to do wake nobody and open Titan\'s next turn once, also after a failed turn and from a card closed and hidden meanwhile',
  async () => {
    const {
      titan,
      task,
    } = await watching({ key: 'records' })
    const before = heard({ titan }).length

    for (const line of [
      'note: Decision: the owner said: keep the old file',
      'note: Halfway through the synthetic export',
      'note: Learned: the list scrolls by itself. Left to do: the phone',
    ]) {
      await workerLine({
        titan,
        key: task,
        line,
      })
    }

    await titan.owner({
      args: [
        'outcome',
        task,
        'done',
        '--note',
        'Closed by the owner',
      ],
    })
    await titan.owner({
      args: [
        'task',
        'hide',
        task,
      ],
    })
    expect(waitingUpdates({ titan })).toEqual([])
    othrys.claude.plan({
      titan: titan.id,
      text: 'A turn that fails.',
      claudeTurnError: 'synthetic provider failure',
    })
    const main = await titan.chat({ text: 'A turn that fails.' })
    await until({
      what: 'the turn to fail',
      check: () => loadTitan({ titanId: titan.id }).state.cards.$titan?.stopCause === 'failed',
    })
    const failed = main.received.findLast(input => input.includes('A turn that fails.'))!
    const news = [
      'Left to do: the phone',
      'Learned: the list scrolls by itself.',
      'Decision: the owner said: keep the old file',
    ].map(text => expect.stringContaining(`(othrys-task:${task}): ${text}`))
    expect(newsLines({ input: failed })).toEqual(news)
    const next = await ask({
      titan,
      text: 'Anything new?',
    })
    expect(newsLines({ input: next })).toEqual(news)
    expect(next).not.toContain('Halfway through the synthetic export')
    expect(await ask({
      titan,
      text: 'And now?',
    })).not.toContain('keep the old file')
    expect(heard({ titan })).toHaveLength(before + 3)
  },
)

test(
  'a decision and an open question that Titan has not heard yet survive a restart',
  async () => {
    const {
      titan,
      task,
    } = await watching({ key: 'restarted' })
    const question = 'needs-you: Which synthetic region?'
    const decision = 'Decision: the old file stays'
    await holdTitan({
      titan,
      text: 'Hold while the news comes.',
    })
    await workerLine({
      titan,
      key: task,
      line: `note: ${decision}`,
    })
    await workerLine({
      titan,
      key: task,
      line: question,
    })
    await othrys.restart({ restored: titan })
    await until({
      what: 'Titan to hear both after the restart',
      check: () => [
        question,
        decision,
      ].every(news => heard({ titan }).some(input => newsLines({ input }).join('\n')
        .includes(news))),
    })
  },
)

test(
  'the owner\'s answer on a drawing to a question of Titan reaches it whole',
  async () => {
    const {
      titan,
      task,
    } = await watching({ key: 'asked' })
    await titan.owner({
      args: [
        'send',
        '--task',
        task,
        '--to-owner',
        '--actor',
        'titan',
        '--text',
        'Which row do you take?',
      ],
    })
    await titan.owner({
      args: [
        'task',
        'send',
        task,
        '--text',
        commentReply({
          draft: '',
          comments: [
            {
              id: 'first',
              messageId: 'drawing:rows:1',
              block: 0,
              offset: 0,
              quote: 'B',
              text: `Row B${', with every column it has now'.repeat(12)}, and no colors`,
              drawing: {
                name: 'rows',
                title: 'Rows',
                version: 1,
                selector: '#b',
              },
            },
          ],
        }),
        '--harness',
        'claude',
      ],
    })
    await until({
      what: 'Titan to hear the whole answer',
      check: () => heard({ titan }).some(input => input.includes('the owner answered you on the drawing')
        && input.includes('and no colors')),
    })
  },
)

test(
  'many decisions reach Titan newest first, with a count of the ones left out',
  async () => {
    const {
      titan,
      task,
    } = await watching({ key: 'many' })

    for (let count = 1; count <= 12; count++) {
      await workerLine({
        titan,
        key: task,
        line: `note: Decision: Choice ${count}. ${'It keeps every row in its order. '.repeat(10)}`,
      })
    }

    const lines = newsLines({
      input: await ask({
        titan,
        text: 'What was decided?',
      }),
    })
    expect(lines[0]).toContain('Decision: Choice 12.')
    expect(lines.join('\n')).not.toContain('Decision: Choice 1.')
    expect(lines.at(-1)).toContain(`${12 - (lines.length - 1)} older ones omitted`)
  },
)

test(
  'a decision inside a report that reaches Titan whole is said once',
  async () => {
    const {
      titan,
      task,
    } = await watching({ key: 'said-once' })
    await workerLine({
      titan,
      key: task,
      line: 'done: Export written. Left to do: the phone',
    })
    const wake = await until({
      what: 'Titan to hear the report',
      check: () => heard({ titan }).find(input => input.includes('- record') && input.includes('done: Export written.')),
    })
    const [context = ''] = wake.split('<othrys-context>').at(-1)!.split('</othrys-context>')
    expect(context.split('Left to do: the phone')).toHaveLength(2)
  },
)

test(
  'the routine helper takes a drawing of a card that waits on nobody, and Titan hears its outcome instead',
  async () => {
    const {
      titan,
      worker,
      task,
    } = await watching({ key: 'helped' })
    await titan.owner({
      args: [
        'titan',
        'set',
        '--helper',
        'auto',
      ],
    })
    let batch = ''
    othrys.claude.plan({
      titan: titan.id,
      match: ({ text }) => {
        const granted = text.includes('Granted tasks:')

        if (granted) {
          batch = text
        }

        return granted
      },
      reply: JSON.stringify({
        outcomes: [
          {
            task,
            audience: 'owner',
            silent: false,
            summary: 'The synthetic drawing waits for the owner.',
          },
        ],
      }),
    })
    await titan.as({ session: worker }).run({
      args: drawingPage({
        titan,
        name: 'helped',
      })({ body: 'one' }),
    })
    const wake = await until({
      what: 'Titan to hear the outcome of the helper',
      check: () => heard({ titan }).find(input => input.includes('The synthetic drawing waits for the owner.')),
    })
    expect(batch).toContain('drawing: Drawing helped, version 1, is ready for the owner')
    expect(wake).not.toContain('version 1, is ready for the owner')
  },
)
