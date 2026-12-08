import { beforeAll, expect, test } from 'vitest'
import { agentCli, startOthrys, until, type AgentSession, type Othrys, type Titan } from './setup/othrys.ts'
import { workerLine } from './setup/worker-log.ts'
import { loadTitan } from '#core/store.ts'
import { emptyTitan, reduce } from '#core/reducer.ts'
import type { TitanEvent } from '#core/model.ts'

let othrys: Othrys

const notes = ({ titan }: { titan: Titan }) =>
  loadTitan({ titanId: titan.id }).state.contextNotes ?? []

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
    check: () => session.answered >= session.received.length,
  })
  await idle({ titan })

  return {
    session,
    heard: session.received.find(message => message.endsWith(text))!,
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
  'a report stays listed after a quiet turn and a restart until Titan processes its ID',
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
    expect(after.heard).toContain(`- record ${JSON.stringify(id)}`)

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

    const final = await turn({
      titan,
      text: 'And now?',
    })
    expect(final.heard).not.toContain('Export written')
    expect(final.heard).toContain(`- record ${JSON.stringify(idOf({
      text: later,
      report: 'Upload needs a password',
    }))}`)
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
    await titan.chat({ text: 'Busy for now.' })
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
  },
  {
    how: 'a failed helper batch',
    reply: () => 'not an outcome',
    listed: 'done: Findings written',
  },
])(
  '$how stays with Titan until processed, without waking it again',
  async ({
    reply,
    listed,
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
    othrys.claude.plan({
      titan: titan.id,
      match: ({ text }) => text.includes('Granted tasks:'),
      reply: reply({ task }),
    })
    await workerLine({
      titan,
      key: 'findings',
      line: 'done: Findings written',
    })
    const wake = await reportWake({
      session,
      report: listed,
    })
    const id = idOf({
      text: wake,
      report: listed,
    })!
    await until({
      what: 'the wake turn to finish',
      check: () => notes({ titan }).some(note => note.id === id && note.shown),
    })
    const turns = session.received.length

    const next = await turn({
      titan,
      text: 'Status?',
    })
    expect(next.heard).toContain(`- record ${JSON.stringify(id)}`)
    expect(next.session.received).toHaveLength(turns + 1)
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
  'an upgrade keeps the helper outcomes the earlier server had not delivered',
  () => {
    const state = {
      ...emptyTitan(),
      helper: {
        runs: {},
        handled: [],
        wakes: [],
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

    const first = await turn({
      titan,
      text: 'Status?',
    })
    const second = await turn({
      titan,
      text: 'Anything new?',
    })

    expect(session.received).toHaveLength(3)
    expect(first.heard.includes('Reran the flaky check.')).toBe(!silent)
    expect(second.heard).not.toContain('Reran the flaky check.')
    expect(session.received.join('\n').split('Reran the flaky check.')).toHaveLength(shown)
  },
)
