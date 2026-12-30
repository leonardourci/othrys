// Runs for: apps/server/runner, apps/server/workers, apps/server/messages, apps/server/app
// Holds: workers in the runner through a restart of Othrys, with real processes on both sides.
import { readFileSync } from 'node:fs'
import { afterEach, beforeAll, expect, test } from 'vitest'
import { enqueueSteering } from '#messages/inbox.ts'
import { decideReply } from '#messages/reply-rules.ts'
import { applyDecision } from '#store/decision.ts'
import { loadTitan } from '#store/store.ts'
import { withWriter } from '#store/writer.ts'
import { decideOutcome } from '#tasks/delivery/outcome.ts'
import { decideSessionFacts } from '#workers/session-facts.ts'
import { until, type Othrys, type Titan } from '../setup/othrys.ts'
import { alive, forgetHeard, gone, health, heard, heardWith, letGo, startWithRunnerAgents, startWorker } from '../setup/runner-agents.ts'

let othrys: Othrys

beforeAll(async () => {
  othrys = await startWithRunnerAgents()
})

afterEach(forgetHeard)

const ownerWrites = async ({
  titan,
  key,
  text,
}: {
  titan: Titan
  key: string
  text: string
}) => {
  const args = [
    'task',
    'send',
    key,
    '--text',
    text,
    '--harness',
    'codex',
    '--event-id',
    `${titan.id}-${key}-${text.length}`,
  ]
  await titan.owner({ args })

  return async () => (await titan.owner({ args })).state as string
}

const turnOf = ({
  titan,
  task,
}: {
  titan: Titan
  task: string
}) => loadTitan({ titanId: titan.id }).state.cards[task]?.sessionActivity

test(
  'a worker goes on through a restart, hears a message sent before and one sent after it once each, and ends with its task',
  async () => {
    const titan = await othrys.titan()
    const key = 'through'
    const worker = await startWorker({
      titan,
      key,
      brief: 'Work on this for a while [hold:worker-through]',
    })
    const say = ({ text }: { text: string }) => titan.owner({
      args: [
        'send',
        '--task',
        key,
        '--text',
        text,
        '--actor',
        'titan',
        '--about',
        'update',
      ],
    })
    await say({ text: 'Said before the restart' })
    await until({
      what: 'the first message to reach the worker',
      check: () => heardWith({ text: 'Said before the restart' })[0],
    })
    expect((await health({ othrys })).midTurn).toBe(false)
    await othrys.restart({ restored: { id: titan.id } })
    await say({ text: 'Said after the restart' })
    await until({
      what: 'the second message to reach the worker',
      check: () => heardWith({ text: 'Said after the restart' })[0],
    })
    expect(heardWith({ text: 'Said before the restart' })).toHaveLength(1)
    expect(heardWith({ text: 'Said after the restart' })).toHaveLength(1)
    expect(heardWith({ text: 'Said after the restart' })[0]!.pid).toBe(worker.pid)
    expect(heardWith({ text: 'restarted during your turn' })).toEqual([])
    expect(await alive({ pid: worker.pid })).toBe(true)

    await titan.owner({
      args: [
        'outcome',
        key,
        'done',
      ],
    })
    await gone({ pid: worker.pid })
  },
)

test(
  'a worker whose turn ended while Othrys was away can be written to, and a message it never got is handed over',
  async () => {
    const titan = await othrys.titan()
    const key = 'ended-away'
    const worker = await startWorker({
      titan,
      key,
      brief: 'Finish while Othrys is away [hold:worker-away]',
    })
    const task = await titan.task({ key })
    await othrys.restart({
      whileStopped: async () => {
        await withWriter({
          titanId: titan.id,
          fn: ({ writer }) => enqueueSteering({
            writer,
            ref: task.id,
            id: `${titan.id}-instruction`,
            text: 'Saved but never rung',
            source: 'titan',
            meta: {
              actor: 'titan',
              at: '2026-01-01T00:00:00.000Z',
            },
          }),
        })
        letGo({ hold: 'worker-away' })
        await until({
          what: 'the worker\'s turn to end without Othrys',
          check: () => readFileSync(
            worker.transcript,
            'utf8',
          ).includes('task_complete'),
        })
      },
      restored: { id: titan.id },
    })
    const rung = await until({
      what: 'the saved instruction to reach the worker',
      check: () => heardWith({ text: 'Saved but never rung' })[0],
    })
    expect(rung.pid).toBe(worker.pid)
    await until({
      what: 'the worker to finish what it was told',
      check: async () => (await titan.task({ key })).status !== 'running',
    })
    await othrys.restart({ restored: { id: titan.id } })
    expect(heardWith({ text: 'Saved but never rung' })).toHaveLength(1)
    expect(heardWith({ text: 'Finish while Othrys is away' })).toHaveLength(1)
    expect(await alive({ pid: worker.pid })).toBe(true)
  },
)

test(
  'a worker paused in its turn is told to go on once when it is resumed',
  async () => {
    const titan = await othrys.titan()
    const key = 'paused-turn'
    const worker = await startWorker({
      titan,
      key,
      brief: 'Work until somebody pauses this [hold:worker-paused]',
    })
    await titan.owner({
      args: [
        'pause',
        '--task',
        key,
      ],
    })
    await gone({ pid: worker.pid })
    await titan.owner({
      args: [
        'resume',
        '--task',
        key,
      ],
    })
    const resumed = await until({
      what: 'the worker to be told to go on',
      check: () => heard().find(({
        thread,
        pid,
      }) => thread === worker.thread && pid !== worker.pid),
    })
    letGo({ hold: 'worker-paused' })
    await until({
      what: 'the worker to finish what it was told',
      check: async () => (await titan.task({ key })).status !== 'running',
    })
    expect(heard().filter(({ pid }) => pid === resumed.pid)).toHaveLength(1)
    expect(heardWith({ text: 'Work until somebody pauses this' })).toHaveLength(1)
  },
)

test(
  'two workers go on through one restart, and each hears only its own messages, once',
  async () => {
    const titan = await othrys.titan()
    const keys = [
      'first-of-two',
      'second-of-two',
    ]
    const workers = await Promise.all(keys.map(key => startWorker({
      titan,
      key,
      brief: `Work on ${key} [hold:both]`,
    })))
    await othrys.restart({ restored: { id: titan.id } })
    letGo({ hold: 'both' })
    await Promise.all(keys.map(key => ownerWrites({
      titan,
      key,
      text: `Only for ${key}`,
    })))

    for (const [
      index,
      key,
    ] of keys.entries()) {
      await until({
        what: `${key} to hear its message`,
        check: () => heardWith({ text: `Only for ${key}` })[0],
      })
      const own = heard().filter(({ thread }) => thread === workers[index]!.thread)
      expect(own.map(({ pid }) => pid)).toEqual([
        workers[index]!.pid,
        workers[index]!.pid,
      ])
      expect(own[1]!.input).toContain(`Only for ${key}`)
    }
  },
)

test(
  'Stop ends the turn of a worker in the runner, a restart leaves it stopped, and the next message goes to the same agent',
  async () => {
    const titan = await othrys.titan()
    const key = 'stopped-turn'
    const worker = await startWorker({
      titan,
      key,
      brief: 'Work until somebody presses Stop [hold:worker-stopped]',
    })
    const { id: task } = await titan.task({ key })
    await titan.owner({
      args: [
        'task',
        'stop',
        key,
      ],
    })
    await until({
      what: 'the turn to be stopped',
      check: () => turnOf({
        titan,
        task,
      }) === 'interrupted',
    })
    await othrys.restart({ restored: { id: titan.id } })
    expect(turnOf({
      titan,
      task,
    })).toBe('interrupted')
    await ownerWrites({
      titan,
      key,
      text: 'Go on after all',
    })
    await until({
      what: 'the worker to hear the next message',
      check: () => heardWith({ text: 'Go on after all' })[0],
    })
    expect(heard().filter(({ thread }) => thread === worker.thread)
      .map(({ pid }) => pid)).toEqual([
      worker.pid,
      worker.pid,
    ])
  },
)

test(
  'a worker whose task was closed just before Othrys went down ends at the next start, and nobody goes on with it',
  async () => {
    const titan = await othrys.titan()
    const key = 'closed-away'
    const worker = await startWorker({
      titan,
      key,
      brief: 'Work on a task that closes [hold:worker-closed]',
    })
    const { id: task } = await titan.task({ key })
    await othrys.restart({
      whileStopped: () => withWriter({
        titanId: titan.id,
        fn: ({ writer }) => applyDecision({
          writer,
          decision: decideOutcome({
            state: writer.state,
            ref: task,
            outcome: { state: 'done' },
            meta: {
              actor: 'cli',
              at: writer.state.cards[task]!.createdAt!,
            },
          }),
        }),
      }),
      restored: { id: titan.id },
    })
    await gone({ pid: worker.pid })
    expect(heard().filter(({ thread }) => thread === worker.thread)).toHaveLength(1)
  },
)

test(
  'a message saved for a worker but never handed over reaches it once, without a word about a restart, and one for another agent does not',
  async () => {
    const titan = await othrys.titan()
    const key = 'never-handed'
    const worker = await startWorker({
      titan,
      key,
      brief: 'Finish at once',
    })
    const { id: task } = await titan.task({ key })
    await until({
      what: 'the first turn to end',
      check: () => turnOf({
        titan,
        task,
      }) === 'finished',
    })
    const text = 'Saved, and then Othrys died'
    const elsewhere = `${titan.id}-elsewhere`
    await othrys.restart({
      // KEEP: What a crash between the save and the hand-over leaves.
      whileStopped: () => withWriter({
        titanId: titan.id,
        fn: ({ writer }) => {
          const { agent } = writer.state.cards[task]!
          const session = writer.state.sessions![`codex:${agent!.sessionId}`]!
          const meta = {
            actor: 'othrys',
            // KEEP: Othrys ignores an activity older than the session's last one.
            at: session.activityObservedAt!,
          }

          for (const {
            reply,
            words,
            to,
          } of [
              {
                reply: `${titan.id}-never-handed`,
                words: text,
                to: session.id,
              },
              {
                reply: elsewhere,
                words: 'Handed to an agent this task no longer has',
                to: 'codex:another',
              },
            ]) {
            applyDecision({
              writer,
              decision: decideReply({
                state: writer.state,
                ref: task,
                data: {
                  reply,
                  state: 'queued',
                  route: 'othrys',
                  text: words,
                  worker: {
                    agent: { harness: 'codex' },
                    session: to,
                  },
                },
                meta,
              }),
            })
          }

          applyDecision({
            writer,
            decision: decideSessionFacts({
              state: writer.state,
              session,
              task: writer.state.cards[task],
              fields: {
                agent: agent!,
                activity: 'working',
              },
              source: {
                adapter: 'othrys',
                objectId: agent!.sessionId,
                observedAt: meta.at,
              },
              meta,
            }),
          })
          expect(writer.state.cards[task]!.sessionActivity).toBe('working')
        },
      }),
      restored: { id: titan.id },
    })
    await until({
      what: 'the message to reach the worker',
      check: () => heardWith({ text })[0],
    })
    await othrys.restart({ restored: { id: titan.id } })
    expect(heard().filter(({ thread }) => thread === worker.thread)
      .map(({
        input,
        pid,
      }) => [
        input.includes(text),
        pid,
      ])).toEqual([
      [
        false,
        worker.pid,
      ],
      [
        true,
        worker.pid,
      ],
    ])
    const { replies } = loadTitan({ titanId: titan.id }).state.cards[task]!
    expect(replies?.find(({ id }) => id === elsewhere)?.state).toBe('delivery_unknown')
  },
)

test(
  'a message a worker took and lost with its runner is sent again once, by one rule only',
  async () => {
    const titan = await othrys.titan()
    const key = 'lost-with-runner'
    const worker = await startWorker({
      titan,
      key,
      brief: 'Finish this first',
    })
    const { id: task } = await titan.task({ key })
    await until({
      what: 'the first turn to end',
      check: () => turnOf({
        titan,
        task,
      }) === 'finished',
    })
    const text = 'Taken and lost [unwritten]'
    const state = await ownerWrites({
      titan,
      key,
      text,
    })
    await until({
      what: 'the message to count as delivered',
      check: async () => await state() === 'delivered',
    })
    const { runners: [runner] } = await health({ othrys })
    await othrys.restart({
      whileStopped: async () => {
        process.kill(
          runner!.pid,
          'SIGKILL',
        )
        await gone({ pid: runner!.pid })
      },
      restored: { id: titan.id },
    })
    const again = await until({
      what: 'a new agent to hear the lost message',
      check: () => heardWith({ text }).find(({ pid }) => pid !== worker.pid),
    })
    expect(again.thread).toBe(worker.thread)
    await othrys.restart({ restored: { id: titan.id } })
    expect(heardWith({ text }).map(({ pid }) => pid)).toEqual([
      worker.pid,
      again.pid,
    ])
    expect(heardWith({ text: 'restarted during your turn' })).toEqual([])
  },
)
