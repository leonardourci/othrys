// Runs for: apps/server/chat, apps/server/messages, apps/server/routine-helper, apps/server/titan
import { appendFileSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { isNotice } from '#titan/notices.ts'
import { beforeAll, expect, onTestFinished, test } from 'vitest'
import { flushLogs } from '#diagnostics/diagnostics.ts'
import { logFiles } from '#diagnostics/log-files.ts'
import { agentCli, startOthrys, until, type AgentSession, type Othrys, type Titan } from '../setup/othrys.ts'
import { prepareWorkerLogFile, workerLine } from '../setup/worker-log.ts'
import { readEvents } from '#store/event-log.ts'
import { loadTitan } from '#store/store.ts'
import { emptyTitan } from '#store/empty-titan.ts'
import { reduce } from '#store/reducer.ts'
import type { TitanEvent } from '#store/model.ts'

let othrys: Othrys

const notes = ({ titan }: { titan: Titan }) =>
  (loadTitan({ titanId: titan.id }).state.contextNotes ?? []).filter(note => !isNotice({ note }))

beforeAll(async () => {
  othrys = await startOthrys()
})

const idOf = ({
  text,
  report,
}: {
  text: string
  report: string
}) => {
  const line = text.split('\n').find(line => line.startsWith('- record ') && line.includes(report))
  const quoted = line?.match(/^- record ("[^"]+")/)?.[1]

  return quoted ? JSON.parse(quoted) as string : undefined
}

const idle = ({ titan }: { titan: Titan }) => until({
  what: 'Titan to be idle',
  check: () => {
    const state = loadTitan({ titanId: titan.id }).state

    return state.cards.$titan?.activity !== 'working'
  },
})

const turn = async ({
  titan,
  text,
}: {
  titan: Titan
  text: string
}) => {
  const session = await titan.chat({ text })
  await until({
    what: `Titan to finish "${text}"`,
    check: () => session.received.some(message => message.includes(text))
      && session.answered >= session.received.length,
  })
  await idle({ titan })

  return {
    session,
    heard: session.received.find(message => message.includes(text))!,
  }
}

const reportWake = ({
  session,
  report,
}: {
  session: AgentSession
  report: string
}) => until({
  what: `Titan to hear "${report}"`,
  check: () => session.received.find(text => idOf({
    text,
    report,
  })),
})

test(
  'a report stays listed after a quiet turn and a restart until Titan processes its ID, and a restart does not bring it back',
  async () => {
    const titan = await othrys.titan()
    const { session } = await turn({
      titan,
      text: 'Watch the export.',
    })
    await titan.startTask({ key: 'export' })
    othrys.claude.plan({
      titan: titan.id,
      match: ({ text }) => text.includes('Export written'),
      reply: 'NO_REPLY',
    })
    await workerLine({
      titan,
      key: 'export',
      line: 'done: Export written',
    })
    const wake = await reportWake({
      session,
      report: 'Export written',
    })
    const id = idOf({
      text: wake,
      report: 'Export written',
    })!
    expect(wake).toContain('othrys titan processed')
    await idle({ titan })

    await othrys.restart()

    const after = await turn({
      titan,
      text: 'Anything left?',
    })
    expect(after.session.received.some(text => text.includes(`- record ${JSON.stringify(id)}`))).toBe(true)

    await workerLine({
      titan,
      key: 'export',
      line: 'blocked: Upload needs a password',
    })
    const later = await until({
      what: 'Titan to hear the later report',
      check: () => after.session.received.find(text => idOf({
        text,
        report: 'Upload needs a password',
      })),
    })
    await idle({ titan })

    for (const processed of [
      [id],
      [],
    ]) {
      const run = await agentCli({
        titan,
        session: after.session,
        args: [
          'titan',
          'processed',
          id,
        ],
      })
      expect(run.output).toMatchObject({ processed })
    }

    await othrys.restart({ restored: titan })
    const final = await turn({
      titan,
      text: 'And now?',
    })
    expect(final.session.received.join('\n')).not.toContain('Export written')
    expect(final.heard).toContain(`- record ${JSON.stringify(idOf({
      text: later,
      report: 'Upload needs a password',
    }))}`)
  },
)

test(
  'Titan can process a report after closing its card, together with the report of an open one',
  async () => {
    const titan = await othrys.titan()
    const { session } = await turn({
      titan,
      text: 'Watch both imports.',
    })
    const ids: string[] = []

    for (const key of [
      'closed',
      'open',
    ]) {
      await titan.startTask({ key })
      await workerLine({
        titan,
        key,
        line: `done: Import ${key}`,
      })
      ids.push(idOf({
        text: await reportWake({
          session,
          report: `Import ${key}`,
        }),
        report: `Import ${key}`,
      })!)
      await idle({ titan })
    }

    await titan.as({ session }).run({
      args: [
        'outcome',
        'closed',
        'done',
      ],
    })
    const run = await agentCli({
      titan,
      session,
      args: [
        'titan',
        'processed',
        ...ids,
      ],
    })

    expect(run.output).toMatchObject({ processed: [ids[1]] })
    expect(notes({ titan }).filter(note => ids.includes(note.id))).toEqual([])
  },
)

test.each([
  {
    how: 'replaced by a new file',
    write: ({
      path,
      text,
    }: {
      path: string
      text: string
    }) => {
      writeFileSync(
        `${path}.new`,
        text,
      )
      renameSync(
        `${path}.new`,
        path,
      )
    },
  },
  {
    how: 'changed in place',
    write: ({
      path,
      text,
    }: {
      path: string
      text: string
    }) => writeFileSync(
      path,
      text,
      { flag: 'r+' },
    ),
  },
])(
  'a worker.log $how tells Titan only the line it never had, and the card keeps the last line',
  async ({ write }) => {
    const titan = await othrys.titan()
    await titan.startTask({ key: 'rewritten' })
    const { id: task } = await titan.task({ key: 'rewritten' })
    const { session } = await turn({
      titan,
      text: 'Watch the drafts',
    })
    const reported = [
      'reply: The first draft is up',
      'blocked: The build needs a token',
      'reply: The token works',
      'waiting: Titan: the choice of design',
    ]

    for (const line of reported) {
      await workerLine({
        titan,
        key: task,
        line,
      })
    }

    await reportWake({
      session,
      report: 'The token works',
    })
    await idle({ titan })
    const recorded = () => readEvents({
      titanId: titan.id,
      cardId: task,
      types: ['task.worker-line'],
    }).length
    const before = recorded()
    const rewriteTo = ({ lines }: { lines: string[] }) => write({
      path: prepareWorkerLogFile({ taskId: task }),
      text: `${lines.join('\n')}\n`,
    })
    rewriteTo({
      lines: [
        'reply: The first draft is online',
        ...reported.slice(1),
      ],
    })
    await reportWake({
      session,
      report: 'The first draft is online',
    })
    await idle({ titan })

    expect(recorded()).toBe(before + 1)
    expect((await titan.owner({
      args: [
        'task',
        'show',
        task,
        '--full',
      ],
    })).task.workerLog).toMatchObject({
      latest: {
        code: 'waiting',
        text: 'Titan: the choice of design',
      },
      status: {
        code: 'blocked',
        text: 'The build needs a token',
      },
    })
    const rewritten = () => logFiles().flatMap(file => readFileSync(
      file.path,
      'utf8',
    ).split('\n')
      .filter(line => line.includes('"worker-log.rewritten"') && line.includes(task))
      .map(line => JSON.parse(line)))
    await flushLogs()
    expect(rewritten()).toMatchObject([{ count: 1 }])

    rewriteTo({
      lines: [
        'reply: The first draft is final',
        ...reported.slice(1),
        'reply: The token works',
      ],
    })
    await until({
      what: 'the changed line and the words written a second time to be recorded',
      check: () => recorded() === before + 3,
    })
  },
)

test(
  'an update no turn presented and an unknown ID cannot be processed, and a worker cannot process',
  async () => {
    const titan = await othrys.titan()
    const { session } = await turn({
      titan,
      text: 'Watch the import.',
    })
    const { worker } = await titan.startTask({ key: 'import' })
    const held = othrys.claude.plan({
      titan: titan.id,
      text: 'Busy for now.',
      hold: true,
    })
    const busy = await titan.chat({ text: 'Busy for now.' })
    await until({
      what: 'Titan to receive the held turn',
      check: () => busy.received.some(text => text.endsWith('Busy for now.')),
    })
    await workerLine({
      titan,
      key: 'import',
      line: 'done: Import written',
    })
    const unpresented = await until({
      what: 'the report to be saved as an update',
      check: () => notes({ titan }).find(note => note.report)?.id,
    })
    const refused = await titan.as({ session }).refused({
      args: [
        'titan',
        'processed',
        unpresented,
      ],
    })
    expect(refused.code).toBe('NOT_PRESENTED')
    expect((await titan.as({ session }).refused({
      args: [
        'titan',
        'processed',
        'no-such-update',
      ],
    })).code).toBe('NOT_FOUND')
    expect((await titan.as({ session: worker }).refused({
      args: [
        'titan',
        'processed',
        unpresented,
      ],
    })).code).toBe('VALIDATION_ERROR')
    held.release()
  },
)

test.each([
  {
    how: 'a helper outcome',
    reply: ({ task }: { task: string }) => JSON.stringify({
      outcomes: [
        {
          task,
          audience: 'owner',
          summary: 'The report is ready.',
        },
      ],
    }),
    listed: 'The report is ready.',
    checkForExtraWake: true,
  },
  {
    how: 'a failed helper batch',
    reply: () => 'not an outcome',
    listed: 'done: Findings written',
    checkForExtraWake: false,
  },
])(
  '$how stays with Titan until processed',
  async ({
    reply,
    listed,
    checkForExtraWake,
  }) => {
    const titan = await othrys.titan()
    await titan.owner({
      args: [
        'titan',
        'set',
        '--helper',
        'auto',
      ],
    })
    const { session } = await turn({
      titan,
      text: 'Investigate.',
    })
    await titan.startTask({ key: 'findings' })
    const { id: task } = await titan.task({ key: 'findings' })
    const helperTurn = othrys.claude.plan({
      titan: titan.id,
      match: ({ text }) => text.includes('Granted tasks:'),
      reply: reply({ task }),
      hold: true,
    })
    await workerLine({
      titan,
      key: 'findings',
      line: 'done: Findings written',
    })
    await until({
      what: 'the helper to receive the findings',
      check: () => othrys.claude.sessions.some(helper =>
        helper.env.OTHRYS_TITAN === titan.id && helper.env.OTHRYS_ACTOR?.startsWith('helper:')
        && helper.received.some(text => text.includes('Granted tasks:'))),
    })
    const duringGrant = await turn({
      titan,
      text: 'I have a separate question.',
    })
    expect(idOf({
      text: duringGrant.heard,
      report: 'Findings written',
    })).toBeUndefined()
    const beforeHandback = session.received.length
    helperTurn.release()
    const wake = await until({
      what: 'Titan to receive the helper outcome or handback',
      check: () => session.received.slice(beforeHandback).find(text => idOf({
        text,
        report: listed,
      })),
    })
    const id = idOf({
      text: wake,
      report: listed,
    })!
    await until({
      what: 'the wake turn to finish',
      check: () => notes({ titan }).some(note => note.id === id && note.shown),
    })

    if(checkForExtraWake) {
      await until({
        what:'the helper result to receive its finite reminder',
        check:()=>notes({titan}).some(note=>note.id===id&&note.deliveries===2),
      })
      await idle({titan})
    }

    const turns = session.received.length

    const next = await turn({
      titan,
      text: 'Status?',
    })
    expect(next.heard).toContain(`- record ${JSON.stringify(id)}`)

    if (checkForExtraWake) {
      expect(next.session.received).toHaveLength(turns + 1)
    }

    expect((await titan.as({ session: next.session }).refused({
      args: [
        'titan',
        'processed',
        `${id}:unknown`,
      ],
    })).code).toBe('NOT_FOUND')
    await titan.as({ session: next.session }).run({
      args: [
        'titan',
        'processed',
        id,
      ],
    })
    expect((await turn({
      titan,
      text: 'Done?',
    })).heard).not.toContain(listed)
  },
)

test(
  'a helper nudges its granted worker as its own batch, even when it sets a made-up helper name',
  async () => {
    const titan = await othrys.titan()
    await titan.owner({
      args: [
        'titan',
        'set',
        '--helper',
        'auto',
      ],
    })
    await turn({
      titan,
      text: 'Watch the worker.',
    })
    await titan.startTask({ key: 'nudged' })
    const { id: task } = await titan.task({ key: 'nudged' })
    const helperTurn = othrys.claude.plan({
      titan: titan.id,
      match: ({ text }) => text.includes('Granted tasks:'),
      hold: true,
    })
    onTestFinished(() => helperTurn.release())
    await workerLine({
      titan,
      key: 'nudged',
      line: 'blocked: Retry the synthetic check',
    })
    const helper = await until({
      what: 'the helper to receive its grant',
      check: () => othrys.claude.sessions.find(session => session.env.OTHRYS_TITAN === titan.id
        && session.received.some(text => text.includes('Granted tasks:'))),
    })
    const [batch] = Object.keys(loadTitan({ titanId: titan.id }).state.helper?.runs ?? {})
    const actor = `helper:${batch}`
    expect(helper.env.OTHRYS_ACTOR).toBe(actor)

    for (const {
      name,
      flags,
    } of [
        {
          name: actor,
          flags: [],
        },
        {
          name: 'helper:default',
          flags: [],
        },
        {
          name: actor,
          flags: [
            '--actor',
            'helper:default',
          ],
        },
      ]) {
      const text = `Retry the check, sent as ${name} ${flags.join(' ')}`
      await titan.as({
        session: helper,
        env: {
          ...helper.env,
          OTHRYS_ACTOR: name,
        },
      }).run({
        args: [
          'send',
          '--task',
          task,
          '--text',
          text,
          ...flags,
        ],
      })
      const sent = readEvents({
        titanId: titan.id,
        cardId: task,
      }).filter(event => event.type === 'card.replied' && event.data.text === text)
      expect(sent).not.toHaveLength(0)

      for (const event of sent) {
        expect(event.actor).toBe(actor)
        expect(event.notices ?? []).toEqual([])
      }
    }
  },
)

test(
  'compacting, changing model and restarting keep the pending update, and processing it leaves a newer one',
  async () => {
    const titan = await othrys.titan()
    await turn({
      titan,
      text: 'Ship the migration.',
    })
    await titan.startTask({ key: 'migration' })
    othrys.claude.plan({
      titan: titan.id,
      match: ({ text }) => text.includes('Schema migrated'),
      reply: 'NO_REPLY',
    })
    await workerLine({
      titan,
      key: 'migration',
      line: 'done: Schema migrated',
    })
    const first = await until({
      what: 'Titan to be shown the result',
      check: () => notes({ titan }).find(note => note.shown),
    })
    othrys.claude.plan({
      titan: titan.id,
      text: '/compact',
      compacting: true,
      compactTo: 1000,
    })
    await turn({
      titan,
      text: '/compact',
    })
    const page = await titan.page()
    await page.send({
      name: 'titan-agent',
      args: [
        JSON.stringify({
          harness: 'claude',
          model: 'sonnet',
        }),
      ],
    })
    page.close()
    const held = othrys.claude.plan({
      titan: titan.id,
      match: ({ text }) => text.endsWith('Hold this turn.'),
      hold: true,
    })
    const switched = await titan.chat({ text: 'Hold this turn.' })
    expect(switched.received.at(-1)).toContain(`- record ${JSON.stringify(first.id)}`)

    await workerLine({
      titan,
      key: 'migration',
      line: 'blocked: Backfill needs approval',
    })
    const second = await until({
      what: 'the newer report to be saved',
      check: () => notes({ titan }).find(note => note.text.includes('Backfill needs approval')),
    })
    const process = async ({ id }: { id: string }) => (await agentCli({
      titan,
      session: switched,
      args: [
        'titan',
        'processed',
        id,
      ],
    })).output
    expect(await process({ id: second.id })).toMatchObject({ code: 'NOT_PRESENTED' })
    expect(await process({ id: first.id })).toMatchObject({ processed: [first.id] })
    held.release()
    await idle({ titan })
    await othrys.restart()

    expect(notes({ titan }).filter(note => note.report)
      .map(note => note.id)).toEqual([second.id])
  },
)

test(
  'an upgrade keeps the helper outcomes the earlier server had not delivered',
  () => {
    const state = {
      ...emptyTitan(),
      helper: {
        runs: {},
        delivered: 5,
        outcomes: [
          {
            task: 'seen',
            audience: 'owner' as const,
            summary: 'Already delivered',
            seq: 3,
          },
          {
            task: 'waiting',
            audience: 'owner' as const,
            summary: 'Still owed',
            seq: 9,
          },
          {
            task: 'chore',
            audience: 'routine' as const,
            summary: 'Routine chore',
            seq: 10,
          },
        ],
      },
    }
    const event: TitanEvent = {
      v: 1,
      seq: 11,
      id: 'titan.updates-carried',
      at: '2026-12-07T00:00:00.000Z',
      actor: 'othrys',
      cardId: '$titan',
      type: 'titan.updates-carried',
      data: {},
    }

    const upgraded = reduce({
      state: {
        ...state,
        seq: 10,
      },
      event,
    })

    expect(upgraded.contextNotes?.map(note => note.text)).toEqual(['Still owed'])
    expect(upgraded.helper).toMatchObject({ carried: true })
  },
)

test.each([
  {
    how: 'shows once on Titan\'s next turn',
    silent: false,
    shown: 2,
  },
  {
    how: 'never shows when silent',
    silent: true,
    shown: 1,
  },
])(
  'routine helper work wakes nobody and $how',
  async ({
    silent,
    shown,
  }) => {
    const titan = await othrys.titan()
    await titan.owner({
      args: [
        'titan',
        'set',
        '--helper',
        'auto',
      ],
    })
    const { session } = await turn({
      titan,
      text: 'Keep the checks green.',
    })
    await titan.startTask({ key: 'checks' })
    const { id: task } = await titan.task({ key: 'checks' })
    othrys.claude.plan({
      titan: titan.id,
      match: ({ text }) => text.includes('Granted tasks:'),
      reply: JSON.stringify({
        outcomes: [
          {
            task,
            audience: 'routine',
            silent,
            summary: 'Reran the flaky check.',
          },
        ],
      }),
    })
    await workerLine({
      titan,
      key: 'checks',
      line: 'blocked: A check is flaky',
    })
    await until({
      what: 'the helper to record its routine outcome',
      check: () => loadTitan({ titanId: titan.id }).state.helper?.outcomes.length === 1,
    })

    othrys.claude.plan({
      titan: titan.id,
      text: '/compact',
      compacting: true,
      compactTo: 1000,
    })
    expect(session.received).toHaveLength(1)
    await titan.chat({ text: '/compact' })
    await until({
      what: 'the save request and native compaction to finish',
      check: () => loadTitan({ titanId: titan.id }).state.cards.$titan?.compaction?.operations
        .some(operation => operation.state === 'done'),
    })
    const saving = session.received.find(text => text.includes('Run the inscribe skill now'))
    expect(saving).toBeDefined()
    expect(saving?.includes('Reran the flaky check.')).toBe(!silent)
    const first = await turn({
      titan,
      text: 'Status?',
    })
    const second = await turn({
      titan,
      text: 'Anything new?',
    })

    expect(session.received.filter(text => ![
      'Keep the checks green.',
      '/compact',
      'Status?',
      'Anything new?',
    ].some(sent => text.includes(sent)))).toEqual([])
    expect(first.heard).not.toContain('Reran the flaky check.')
    expect(second.heard).not.toContain('Reran the flaky check.')
    expect(session.received.join('\n').split('Reran the flaky check.')).toHaveLength(shown)
  },
)

test(
  'the helper takes a blocked report that the worker followed at once with a wait, and its outcome closes the report',
  async () => {
    const titan = await othrys.titan()
    await titan.owner({
      args: [
        'titan',
        'set',
        '--helper',
        'auto',
      ],
    })
    await turn({
      titan,
      text: 'Keep the uploads going.',
    })
    await titan.startTask({ key: 'uploads' })
    const { id: task } = await titan.task({ key: 'uploads' })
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
            audience: 'routine',
            silent: true,
            summary: 'Tried the upload again.',
          },
        ],
      }),
    })
    appendFileSync(
      prepareWorkerLogFile({ taskId: task }),
      'blocked: The upload is refused\nwaiting: The next try\n',
    )
    await until({
      what: 'the helper to record its outcome',
      check: () => loadTitan({ titanId: titan.id }).state.helper?.outcomes.length === 1,
    })
    expect(batch).toContain('blocked: The upload is refused (newer line: waiting: The next try)')
    const { contextNotes } = loadTitan({ titanId: titan.id }).state
    expect(contextNotes?.filter(note => note.report)).toEqual([])
  },
)

const LONG_REPORT = 'Every row keeps its order and the page shows it without a jump. '.repeat(6)

test(
  'twenty open reports reach Titan in one turn, the newest whole and the older ones on a line each, and one command closes them all',
  async () => {
    const titan = await othrys.titan()
    await turn({
      titan,
      text: 'Watch the synthetic batch.',
    })
    await titan.owner({ args: ['pause'] })

    for (let index = 0; index < 20; index++) {
      const created = await titan.owner({
        args: [
          'task',
          'create',
          '--no-start',
          '--title',
          `Synthetic piece ${index}`,
        ],
      })
      await workerLine({
        titan,
        key: created.card.id,
        line: `reply: Piece ${index} begins. ${LONG_REPORT}Piece ${index} ends.`,
      })
    }

    await titan.owner({ args: ['resume'] })
    const session = await until({
      what: 'Titan to hear the newest report',
      check: () => othrys.claude.sessions.find(candidate => candidate.env.OTHRYS_TITAN === titan.id
        && candidate.received.some(text => text.includes('Piece 19 ends.'))),
    })
    const wake = session.received.find(text => text.includes('Piece 19 ends.'))
    const ids = notes({ titan }).filter(note => note.report)
      .map(note => note.id)
    expect(ids).toHaveLength(20)

    for (const id of ids) {
      expect(wake).toContain(`- record ${JSON.stringify(id)}`)
    }

    expect(wake).toContain('Piece 0 begins.')
    expect(wake).not.toContain('Piece 0 ends.')
    const run = await agentCli({
      titan,
      session,
      args: [
        'titan',
        'processed',
        ...ids,
      ],
    })
    expect(run.output).toMatchObject({ processed: ids })
  },
)

test(
  'a report Titan has read takes one line in its next turn, and comes whole again after a compaction',
  async () => {
    const titan = await othrys.titan()
    const { session } = await turn({
      titan,
      text: 'Watch the long report.',
    })
    await titan.startTask({ key: 'long-report' })
    await workerLine({
      titan,
      key: 'long-report',
      line: `done: The report begins. ${LONG_REPORT}The report ends.`,
    })
    await reportWake({
      session,
      report: 'The report ends.',
    })
    await until({
      what: 'Titan to finish the turn with the report',
      check: () => notes({ titan }).some(note => note.shown),
    })
    await idle({ titan })

    const next = await turn({
      titan,
      text: 'Anything new?',
    })
    expect(next.heard).toContain('The report begins.')
    expect(next.heard).not.toContain('The report ends.')

    othrys.claude.plan({
      titan: titan.id,
      text: '/compact',
      compacting: true,
      compactTo: 1000,
    })
    await turn({
      titan,
      text: '/compact',
    })
    const afterCompaction = await turn({
      titan,
      text: 'What is still open?',
    })
    expect(afterCompaction.heard).toContain('The report ends.')
  },
)

test(
  'a task that goes on with another agent frees no slot, and workers that leave give Titan one line with the number of waiting cards',
  async () => {
    const titan = await othrys.titan()
    await turn({
      titan,
      text: 'Watch the backlog.',
    })

    for (const title of [
      'First waiting card',
      'Second waiting card',
    ]) {
      await titan.owner({
        args: [
          'task',
          'create',
          '--no-start',
          '--title',
          title,
        ],
      })
    }

    const { card: inReview } = await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--title',
        'Its pull request only waits to be merged',
      ],
    })
    await titan.owner({
      args: [
        'link',
        inReview.id,
        '--url',
        'https://github.com/o/shop/pull/9',
      ],
    })
    const { folder } = await titan.startTask({ key: 'moves-on' })

    for (const key of [
      'leaves-first',
      'leaves-second',
    ]) {
      await titan.startTask({ key })
    }

    const slotLines = () => notes({ titan }).filter(note => note.text.includes('slot free'))
    await titan.owner({
      args: [
        'task',
        'send',
        'moves-on',
        '--harness',
        'codex',
        '--text',
        'Go on with the other agent',
      ],
    })
    await until({
      what: 'the other agent to take the task over',
      check: () => othrys.codex.sessions.some(session => session.cwd === folder
        && session.received.some(text => text.includes('Go on with the other agent'))),
    })
    expect(slotLines()).toEqual([])

    for (const key of [
      'leaves-first',
      'leaves-second',
    ]) {
      await titan.owner({
        args: [
          'task',
          'detach',
          key,
        ],
      })
    }

    const readyAgain = 2
    const neverStarted = 2
    expect(slotLines()).toHaveLength(1)
    expect(slotLines()[0]!.text).toContain(`${readyAgain + neverStarted} cards are ready in Backlog`)
  },
)
