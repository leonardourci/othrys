// Runs for: apps/server/accounts, apps/server/agents, apps/server/chat, apps/server/messages, apps/server/tasks, apps/server/titan, apps/server/workers
import { appendFileSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeAll, expect, test } from 'vitest'
import { loadTitan } from '#store/store.ts'
import { TITAN_CARD } from '#titan/identity.ts'
import { createTaskFiles } from '#store/file-home.ts'
import { reduce } from '#store/reducer.ts'
import { appendLog, type LogFact } from '#store/log.ts'
import { agentCli, othrys, parsed, startOthrys, until, type Othrys } from '../setup/othrys.ts'
import { workerLine } from '../setup/worker-log.ts'

let app: Othrys

beforeAll(async () => {
  app = await startOthrys()
})

test(
  'worker needs-you stays through a note of the same turn and clears on the next instruction, across restart',
  async () => {
    const titan = await app.titan()
    const { worker } = await titan.startTask({ key: 'worker-status' })
    const task = await titan.task({ key: 'worker-status' })
    const path = join(
      worker.env.OTHRYS_TASK_DIR!,
      'worker.log',
    )
    appendFileSync(
      path,
      'needs-you: Which input should I use?\n',
    )

    await until({
      what: 'plain worker needs-you status',
      check: () => loadTitan({ titanId: titan.id }).state.cards[task.id]?.needsYou?.text === 'Which input should I use?',
    })
    const card = loadTitan({ titanId: titan.id }).state.cards[task.id]!
    expect(card).not.toHaveProperty('asks')
    appendFileSync(
      path,
      'note: Independent work finished\n',
    )
    await until({
      what: 'independent note',
      check: () => loadTitan({ titanId: titan.id }).state.cards[task.id]?.workerLog?.latest.text === 'Independent work finished',
    })
    expect(loadTitan({ titanId: titan.id }).state.cards[task.id]?.needsYou?.text).toBe('Which input should I use?')
    await app.restart({ restored: titan })
    expect(loadTitan({ titanId: titan.id }).state.cards[task.id]?.needsYou?.text).toBe('Which input should I use?')
    await titan.owner({
      args: [
        'send',
        '--task',
        task.id,
        '--text',
        'Use the saved input',
      ],
    })
    expect(loadTitan({ titanId: titan.id }).state.cards[task.id]?.needsYou).toBeFalsy()
    await app.restart({ restored: titan })
    expect(loadTitan({ titanId: titan.id }).state.cards[task.id]?.needsYou).toBeFalsy()
  },
)

test.each([
  { line: 'waiting: The sign-in' },
  { line: 'note: The export is ready for it' },
  { line: 'link: https://example.com/export The export' },
])(
  'a worker that asks the owner and writes "$line" with it still needs the owner, until its next other line',
  async ({ line }) => {
    const titan = await app.titan()
    const { worker } = await titan.startTask({ key: 'asks' })
    const { id } = await titan.task({ key: 'asks' })
    const card = () => loadTitan({ titanId: titan.id }).state.cards[id]!
    appendFileSync(
      join(
        worker.env.OTHRYS_TASK_DIR!,
        'worker.log',
      ),
      `needs-you: Sign in to the synthetic store\n${line}\n`,
    )
    await until({
      what: 'the line after the question',
      check: () => line.startsWith(`${card().workerLog?.latest.code}:`),
    })
    expect(card().needsYou?.text).toBe('Sign in to the synthetic store')
    const { received } = await titan.chat({ text: 'What is open?' })
    expect(received.at(-1)).toContain('Waiting on the owner (1)')
    expect(received.at(-1)).toContain('Sign in to the synthetic store')

    await workerLine({
      titan,
      key: id,
      line: 'reply: Signed in, going on',
    })
    expect(card().needsYou).toBeFalsy()
  },
)

test(
  'a note of a later turn clears the question of an earlier one',
  async () => {
    const titan = await app.titan()
    await titan.startTask({ key: 'asked-before' })
    const { id } = await titan.task({ key: 'asked-before' })
    await workerLine({
      titan,
      key: id,
      line: 'needs-you: Sign in to the synthetic store',
    })
    const { state } = loadTitan({ titanId: titan.id })
    const card = state.cards[id]!
    const laterTurn = '2099-01-01T00:00:00.000Z'
    const after = reduce({
      state: {
        ...state,
        cards: {
          ...state.cards,
          [id]: {
            ...card,
            turnStartedAt: laterTurn,
          },
        },
      },
      event: {
        v: 1,
        seq: state.seq + 1,
        id: 'note-of-a-later-turn',
        at: laterTurn,
        cardId: id,
        actor: `worker:${id}`,
        type: 'task.worker-line',
        data: {
          ...card.workerLog!.latest,
          code: 'note',
          text: 'Signed in, going on',
        },
      },
    })
    expect(card.needsYou?.text).toBe('Sign in to the synthetic store')
    expect(after.cards[id]?.needsYou).toBeFalsy()
  },
)

test(
  'Titan messages to the owner survive worker instructions until an owner reply',
  async () => {
    const titan = await app.titan()
    const { worker } = await titan.startTask({ key: 'owner-status' })
    const task = await titan.task({ key: 'owner-status' })
    const caller = titan.as({ session: worker })
    const send = ({ text }: { text: string }) => titan.owner({
      args: [
        'send',
        '--task',
        task.id,
        '--to-owner',
        '--actor',
        'titan',
        '--text',
        text,
      ],
    })

    await send({ text: 'Which result do you prefer?' })
    expect(loadTitan({ titanId: titan.id }).state.cards[task.id]?.needsYou).toMatchObject({
      audience: 'owner',
      text: 'Which result do you prefer?',
    })
    expect(worker.received.some(text => text.includes('Which result do you prefer?'))).toBe(false)
    await workerLine({
      titan,
      key: task.id,
      line: 'note: Independent work continued',
    })
    expect(loadTitan({ titanId: titan.id }).state.cards[task.id]?.needsYou?.text).toBe('Which result do you prefer?')
    await workerLine({
      titan,
      key: task.id,
      line: 'needs-you: Which source should I use?',
    })
    expect(loadTitan({ titanId: titan.id }).state.cards[task.id]?.needsYou?.text).toBe('Which result do you prefer?')
    await workerLine({
      titan,
      key: task.id,
      line: 'reply: Worker answered a separate follow-up',
    })
    expect(loadTitan({ titanId: titan.id }).state.cards[task.id]?.needsYou?.text).toBe('Which result do you prefer?')
    await app.restart({ restored: titan })
    expect(loadTitan({ titanId: titan.id }).state.cards[task.id]?.needsYou?.text).toBe('Which result do you prefer?')
    await titan.owner({
      args: [
        'titan',
        'send',
        '--task',
        task.id,
        '--text',
        'Keep the first result',
      ],
    })
    expect(loadTitan({ titanId: titan.id }).state.cards[task.id]?.needsYou).toBeFalsy()
    await send({ text: 'Keep investigating?' })
    await titan.owner({
      args: [
        'send',
        '--task',
        task.id,
        '--text',
        'Continue with the saved scope',
        '--about',
        'update',
        '--actor',
        'titan',
      ],
    })
    expect(loadTitan({ titanId: titan.id }).state.cards[task.id]?.needsYou?.text).toBe('Keep investigating?')
    await app.restart({ restored: titan })
    expect(loadTitan({ titanId: titan.id }).state.cards[task.id]?.needsYou?.text).toBe('Keep investigating?')
    await titan.owner({
      args: [
        'send',
        '--task',
        task.id,
        '--text',
        'Worker instruction from the owner',
      ],
    })
    expect(loadTitan({ titanId: titan.id }).state.cards[task.id]?.needsYou?.text).toBe('Keep investigating?')
    await titan.owner({
      args: [
        'titan',
        'send',
        '--task',
        task.id,
        '--text',
        'Yes, keep investigating',
      ],
    })
    expect(loadTitan({ titanId: titan.id }).state.cards[task.id]?.needsYou).toBeFalsy()
    const refused = await caller.refused({
      args: [
        'send',
        '--task',
        task.id,
        '--to-owner',
        '--text',
        'Worker cannot address owner',
      ],
    })
    expect(refused.status).not.toBe(0)
  },
)

test(
  'old questions, pending permissions and tracked replies load as owner messages without rewriting history',
  async () => {
    const titan = await app.titan()
    const fixture = JSON.parse(readFileSync(
      join(
        import.meta.dirname,
        '../setup/fixtures/legacy-questions.json',
      ),
      'utf8',
    )) as {
      decisions: LogFact[]
      worker: LogFact[]
      resolvedWorker: LogFact[]
      workerProgress: LogFact[]
      pending: LogFact[]
      permissionOnly: LogFact[]
      activityTask: LogFact[]
      activityTurns: LogFact[]
      activityResolvedTask: LogFact[]
      activityResolvedTurns: LogFact[]
    }
    let original = ''
    let originalPending = ''
    let originalActivity = ''
    const path = join(
      process.env.OTHRYS_HOME!,
      'projects',
      'ideas',
      'tasks',
      'legacy-decisions',
      'task.log',
    )
    const pendingPath = join(
      process.env.OTHRYS_HOME!,
      'projects',
      'ideas',
      'tasks',
      'legacy-pending',
      'task.log',
    )
    const activityPath = join(
      process.env.OTHRYS_HOME!,
      'projects',
      'ideas',
      'tasks',
      'legacy-activity',
      'activity.log',
    )
    await app.restart({
      restored: titan,
      whileStopped: () => {
        createTaskFiles({
          home: process.env.OTHRYS_HOME!,
          titan: titan.id,
          task: 'legacy-decisions',
          entries: fixture.decisions,
        })
        createTaskFiles({
          home: process.env.OTHRYS_HOME!,
          titan: titan.id,
          task: 'legacy-worker',
          entries: fixture.worker,
        })
        createTaskFiles({
          home: process.env.OTHRYS_HOME!,
          titan: titan.id,
          task: 'legacy-worker-resolved',
          entries: fixture.resolvedWorker,
        })
        createTaskFiles({
          home: process.env.OTHRYS_HOME!,
          titan: titan.id,
          task: 'legacy-worker-progress',
          entries: fixture.workerProgress,
        })
        createTaskFiles({
          home: process.env.OTHRYS_HOME!,
          titan: titan.id,
          task: 'legacy-pending',
          entries: fixture.pending,
        })
        createTaskFiles({
          home: process.env.OTHRYS_HOME!,
          titan: titan.id,
          task: 'legacy-permission-only',
          entries: fixture.permissionOnly,
        })
        createTaskFiles({
          home: process.env.OTHRYS_HOME!,
          titan: titan.id,
          task: 'legacy-activity',
          entries: fixture.activityTask,
        })
        appendLog({
          path: activityPath,
          after: {
            bytes: 0,
            n: 0,
          },
          entries: fixture.activityTurns,
        })
        createTaskFiles({
          home: process.env.OTHRYS_HOME!,
          titan: titan.id,
          task: 'legacy-activity-resolved',
          entries: fixture.activityResolvedTask,
        })
        appendLog({
          path: join(
            process.env.OTHRYS_HOME!,
            'projects',
            'ideas',
            'tasks',
            'legacy-activity-resolved',
            'activity.log',
          ),
          after: {
            bytes: 0,
            n: 0,
          },
          entries: fixture.activityResolvedTurns,
        })
        originalActivity = readFileSync(
          activityPath,
          'utf8',
        )
        originalPending = readFileSync(
          pendingPath,
          'utf8',
        )
        original = readFileSync(
          path,
          'utf8',
        )
      },
    })
    const loaded = loadTitan({ titanId: titan.id }).state
    const card = loaded.cards['legacy-decisions']!
    const activity = await titan.owner({
      args: [
        'task',
        'show',
        'legacy-activity',
        '--full',
      ],
    })
    expect(activity.task.attention).toEqual([])
    expect(activity.task).not.toHaveProperty('permissions')
    expect(activity.task.needsYou).toMatchObject({
      audience: 'owner',
      text: 'Inspect the saved activity output\n\nBash: {"command":"cat activity.log"}',
      at: '2026-12-01T12:01:00Z',
      actor: 'othrys',
    })
    expect((await titan.task({ key: 'legacy-activity' })).status).toBe('needs you')
    const activityChat = await titan.owner({
      args: [
        'task',
        'chat',
        'legacy-activity',
      ],
    })
    expect(activityChat.thread.entries).toContainEqual(expect.objectContaining({
      text: 'Inspect the saved activity output\n\nBash: {"command":"cat activity.log"}',
    }))
    expect((await titan.task({ key: 'legacy-activity-resolved' })).status).not.toBe('needs you')
    expect(loaded.titanMessages?.some(message => message.task === 'legacy-activity-resolved' && message.toOwner)).toBe(false)
    expect(loaded.sessions?.['claude:activity-only']?.attention).toEqual([])
    expect(loaded.sessions?.['claude:activity-only']).not.toHaveProperty('permissions')
    expect(loaded.titanMessages?.filter(message =>
      message.task === 'legacy-activity' && message.toOwner)).toHaveLength(1)
    expect(readFileSync(
      activityPath,
      'utf8',
    )).toBe(originalActivity)
    expect(card).not.toHaveProperty('asks')
    expect(card).not.toHaveProperty('permissions')
    expect(card.attention).toEqual([])
    expect(loaded.sessions?.['claude-code:archived']?.attention).toEqual([])
    expect(loaded.sessions?.['claude-code:archived']).not.toHaveProperty('permissions')
    expect((await titan.task({ key: 'legacy-worker' }))).toMatchObject({
      status: 'needs you',
      latest: 'Choose the saved account',
    })

    expect((await titan.task({ key: 'legacy-worker-resolved' })).status).not.toBe('needs you')
    expect((await titan.task({ key: 'legacy-worker-progress' })).status).not.toBe('needs you')
    const progressed = await titan.owner({
      args: [
        'task',
        'show',
        'legacy-worker-progress',
        '--full',
      ],
    })
    expect(progressed.task.needsYou).toBeFalsy()
    expect(progressed.task.workerLog.latest).toMatchObject({
      code: 'note',
      text: 'Independent work continued',
    })
    expect(card.needsYou).toMatchObject({
      audience: 'owner',
      text: 'Which input?\n\nCSV (recommended): Spreadsheet input\n\nJSON: Nested input',
      actor: 'worker:archived',
    })
    const migrated = loaded.titanMessages?.filter(message =>
      message.task === card.id && message.toOwner)
    expect(migrated?.map(message => message.text)).toEqual([
      'May I land this result?',
      'Bash: {"command":"pwd"}',
      'Which input?\n\nCSV (recommended): Spreadsheet input\n\nJSON: Nested input',
    ])
    const updates = await titan.owner({
      args: [
        'task',
        'updates',
        card.id,
      ],
    })
    expect(updates.events.filter((event: { type: string }) => event.type === 'titan.message')
      .map((event: { data: { text: string } }) => event.data.text)).toEqual([
      'Which input?\n\nCSV (recommended): Spreadsheet input\n\nJSON: Nested input',
      'Bash: {"command":"pwd"}',
      'May I land this result?',
    ])
    expect(readFileSync(
      path,
      'utf8',
    )).toBe(original)
    const pending = await titan.owner({
      args: [
        'task',
        'show',
        'legacy-pending',
        '--full',
      ],
    })
    expect(pending.task.needsYou).toMatchObject({
      audience: 'owner',
      text: 'Which endpoint should I use?',
      actor: 'titan',
      at: '2026-12-01T12:05:00Z',
    })
    expect((await titan.task({ key: 'legacy-pending' })).status).toBe('needs you')
    expect((await titan.task({ key: 'legacy-permission-only' })).status).toBe('needs you')
    const permission = await titan.owner({
      args: [
        'task',
        'show',
        'legacy-permission-only',
        '--full',
      ],
    })
    expect(permission.task.needsYou).toMatchObject({
      audience: 'owner',
      text: 'Inspect the build directory\n\nBash: {"command":"ls build"}',
      actor: 'othrys',
      at: '2026-12-01T12:01:00Z',
    })
    const pendingUpdates = await titan.owner({
      args: [
        'task',
        'updates',
        'legacy-pending',
      ],
    })
    expect(pendingUpdates.events.filter((event: { type: string }) => event.type === 'titan.message')
      .map((event: {
        actor: string
        at: string
        data: { text: string }
      }) => ({
        text: event.data.text,
        actor: event.actor,
        at: event.at,
      }))).toEqual([
      {
        text: 'Which endpoint should I use?',
        actor: 'titan',
        at: '2026-12-01T12:05:00Z',
      },
      {
        text: 'Inspect the build directory\n\nBash: {"command":"ls build"}',
        actor: 'othrys',
        at: '2026-12-01T12:01:00Z',
      },
    ])
    expect(readFileSync(
      pendingPath,
      'utf8',
    )).toBe(originalPending)
    await app.restart({ restored: titan })
    expect((await titan.task({ key: 'legacy-pending' })).status).toBe('needs you')
    expect((await titan.task({ key: 'legacy-activity' })).status).toBe('needs you')
    expect(loadTitan({ titanId: titan.id }).state.titanMessages?.filter(message =>
      message.task === 'legacy-activity' && message.toOwner)).toHaveLength(1)
    expect(loadTitan({ titanId: titan.id }).state.titanMessages?.filter(message =>
      message.task === 'legacy-pending' && message.toOwner)).toHaveLength(2)
    expect(readFileSync(
      pendingPath,
      'utf8',
    )).toBe(originalPending)
    await titan.owner({
      args: [
        'titan',
        'send',
        '--task',
        'legacy-activity',
        '--text',
        'Inspect the saved output',
      ],
    })
    await titan.owner({
      args: [
        'titan',
        'send',
        '--task',
        'legacy-pending',
        '--text',
        'Use localhost and inspect the build',
      ],
    })
    await titan.owner({
      args: [
        'titan',
        'send',
        '--task',
        'legacy-permission-only',
        '--text',
        'Inspect the build directory',
      ],
    })
    await titan.owner({
      args: [
        'titan',
        'send',
        '--task',
        card.id,
        '--text',
        'Use the first input and keep the result',
      ],
    })
    await app.restart({ restored: titan })
    expect(loadTitan({ titanId: titan.id }).state.cards[card.id]?.needsYou).toBeFalsy()
    expect((await titan.task({ key: 'legacy-pending' })).status).not.toBe('needs you')
    expect((await titan.task({ key: 'legacy-activity' })).status).not.toBe('needs you')
    expect((await titan.task({ key: 'legacy-activity-resolved' })).status).not.toBe('needs you')
    expect(loadTitan({ titanId: titan.id }).state.titanMessages?.filter(message =>
      message.task === 'legacy-activity' && message.toOwner)).toHaveLength(1)
    expect(readFileSync(
      activityPath,
      'utf8',
    )).toBe(originalActivity)
    expect((await titan.task({ key: 'legacy-permission-only' })).status).not.toBe('needs you')
    expect(loadTitan({ titanId: titan.id }).state.titanMessages?.filter(message =>
      message.task === 'legacy-pending' && message.toOwner)).toHaveLength(2)
    expect(readFileSync(
      pendingPath,
      'utf8',
    )).toContain(originalPending)
    expect(readFileSync(
      path,
      'utf8',
    )).toContain(original)
  },
)

test(
  'a migrated Titan decision clears through ordinary chat and stays cleared after restart',
  async () => {
    const titan = await app.titan()
    const path = join(
      process.env.OTHRYS_HOME!,
      'titans',
      titan.id,
      'titan.log',
    )
    await app.restart({
      restored: titan,
      whileStopped: () => {
        const last = JSON.parse(readFileSync(
          path,
          'utf8',
        ).trimEnd()
          .split('\n')
          .at(-1)!) as { n: number }
        appendFileSync(
          path,
          `${JSON.stringify({
            n: last.n + 1,
            at: '2026-12-01T12:00:00Z',
            by: 'titan',
            t: 'asked',
            id: 'legacy-titan-ask',
            change: [
              {
                path: [
                  'card',
                  'asks',
                ],
                value: [
                  {
                    id: 'old-titan-decision',
                    at: '2026-12-01T12:00:00Z',
                    actor: 'titan',
                    audience: 'owner',
                    question: 'Which input should Titan use?',
                  },
                ],
              },
            ],
          })}\n`,
        )
      },
    })
    await until({
      what: 'the migrated Titan decision to show',
      check: () => loadTitan({ titanId: titan.id }).state.cards[TITAN_CARD]?.needsYou?.text === 'Which input should Titan use?',
    })
    await titan.owner({
      args: [
        'titan',
        'send',
        '--text',
        'Use CSV',
      ],
    })
    expect(loadTitan({ titanId: titan.id }).state.cards[TITAN_CARD]?.needsYou).toBeFalsy()
    await app.restart({ restored: titan })
    await until({
      what: 'the restarted Titan to hold the owner message',
      check: () => loadTitan({ titanId: titan.id }).state.titanMessages?.some(message => message.text === 'Use CSV'),
    })
    expect(loadTitan({ titanId: titan.id }).state.cards[TITAN_CARD]?.needsYou).toBeFalsy()
  },
)

test(
  'Titan withdraws its own message to the owner, which clears the card and stays withdrawn across restart',
  async () => {
    const titan = await app.titan()
    await titan.startTask({ key: 'withdrawn' })
    const task = await titan.task({ key: 'withdrawn' })
    const send = ({ text }: { text: string }) => titan.owner({
      args: [
        'send',
        '--task',
        task.id,
        '--to-owner',
        '--actor',
        'titan',
        '--text',
        text,
      ],
    })

    const cancel = async ({ message }: { message: string }) => {
      const run = await othrys({
        args: [
          'titan',
          'cancel',
          message,
          '--actor',
          'titan',
          '--titan',
          titan.id,
          '--json',
        ],
        env: process.env,
      })
      expect(
        run.status,
        run.stderr,
      ).toBe(0)

      return parsed(run)
    }

    const needsYou = () => loadTitan({ titanId: titan.id }).state.cards[task.id]?.needsYou
    const sentMessage = ({ id }: { id: string }) => loadTitan({ titanId: titan.id })
      .state.titanMessages?.find(item => item.id === id)
    const earlier = await send({ text: 'Which input should I use?' })
    const sent = await send({ text: 'Approve this result' })
    expect(await cancel({ message: earlier.message })).toMatchObject({ cancelled: earlier.message })
    expect(needsYou()?.text).toBe('Approve this result')
    expect(await cancel({ message: sent.message })).toMatchObject({ cancelled: sent.message })
    expect(needsYou()).toBeFalsy()
    expect(sentMessage({ id: sent.message })).toMatchObject({ stopped: true })
    await app.restart({ restored: titan })
    expect(needsYou()).toBeFalsy()
    expect(sentMessage({ id: sent.message })).toMatchObject({ stopped: true })
  },
)

test(
  'task status, note, link and reply write the worker report lines from the worker session, with hints on mistakes',
  async () => {
    const titan = await app.titan()
    const { worker } = await titan.startTask({ key: 'reporting' })
    const task = await titan.task({ key: 'reporting' })
    const caller = titan.as({ session: worker })
    const latest = async () => (await titan.owner({
      args: [
        'task',
        'show',
        task.id,
        '--full',
      ],
    })).task.workerLog?.latest

    const first = await caller.run({
      args: [
        'task',
        'status',
        'waiting',
        'CI is running',
        '--until',
        '30',
      ],
    })
    expect(first.notices).toBeUndefined()
    await until({
      what: 'the waiting report to be folded',
      check: async () => (await latest())?.code === 'waiting',
    })
    expect(await latest()).toMatchObject({
      code: 'waiting',
      text: 'CI is running until 30',
    })
    await caller.run({
      args: [
        'task',
        'note',
        'Halfway through',
        '--about',
        'update',
      ],
    })
    await until({
      what: 'the note to be folded',
      check: async () => (await latest())?.code === 'note',
    })
    await caller.run({
      args: [
        'task',
        'link',
        'https://example.com/result',
        'Result',
      ],
    })
    const reply = await agentCli({
      session: worker,
      titan,
      args: [
        'task',
        'reply',
        'It listens on port 8080',
        '--about',
        'update',
      ],
    })
    expect(reply.status).toBe(0)
    const mistake = await agentCli({
      session: worker,
      titan,
      args: [
        'task',
        'status',
        'finished',
        'All done',
      ],
    })
    expect(mistake.status).toBe(2)
    expect(mistake.output.help).toContain('states are done, waiting, needs-you, blocked')
    const waitWithoutText = await caller.refused({
      args: [
        'task',
        'status',
        'waiting',
        '--until',
        '30',
      ],
    })
    expect(waitWithoutText.code).toBe('VALIDATION_ERROR')
    const unreadableUntil = await caller.refused({
      args: [
        'task',
        'status',
        'waiting',
        'CI is running',
        '--until',
        'tomorrow',
      ],
    })
    expect(unreadableUntil.code).toBe('VALIDATION_ERROR')

    for (const value of [
      'tomorrow until 30',
      '2026-12-24',
      '2026-13-24T15:00Z',
      '2026-12-24T15:00Z extra',
      '999999999999999999999',
    ]) {
      const invalidUntil = await caller.refused({
        args: [
          'task',
          'status',
          'waiting',
          'CI is running',
          '--until',
          value,
        ],
      })
      expect(invalidUntil.code).toBe('VALIDATION_ERROR')
    }

    await caller.run({
      args: [
        'task',
        'status',
        'waiting',
        'Paused until the review lands',
        '--until',
        '30',
      ],
    })
    const { worker: otherWorker } = await titan.startTask({ key: 'reporting-other' })
    const otherTask = await titan.task({ key: 'reporting-other' })
    const elsewhere = await caller.run({
      args: [
        'task',
        'note',
        'Not mine',
        '--about',
        'update',
        '--task',
        otherTask.id,
      ],
    })
    expect(elsewhere.notices).toContainEqual(expect.objectContaining({ reason: expect.stringContaining('another task') }))
    expect(readFileSync(
      join(
        otherWorker.env.OTHRYS_TASK_DIR!,
        'worker.log',
      ),
      'utf8',
    )).toBe('note: Not mine\n')
    expect(readFileSync(
      join(
        worker.env.OTHRYS_TASK_DIR!,
        'worker.log',
      ),
      'utf8',
    )).toBe([
      'waiting: CI is running until 30',
      'note: Halfway through',
      'link: https://example.com/result Result',
      'reply: It listens on port 8080',
      'waiting: Paused until the review lands until 30',
      '',
    ].join('\n'))
  },
)
