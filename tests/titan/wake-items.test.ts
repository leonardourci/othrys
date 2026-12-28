// Runs for: apps/server/chat, apps/server/messages, apps/server/titan, apps/server/workers
import { appendFileSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeAll, expect, onTestFinished, test } from 'vitest'
import { applyDecision } from '#store/decision.ts'
import { readEvents } from '#store/event-log.ts'
import { loadTitan } from '#store/store.ts'
import { withWriter } from '#store/writer.ts'
import { TITAN_CARD } from '#titan/identity.ts'
import { titanEvent } from '#titan/titan.ts'
import { startOthrys, until, type Othrys, type Titan } from '../setup/othrys.ts'
import { stallClock } from '../setup/stall-clock.ts'
import { prepareWorkerLogFile, workerLine } from '../setup/worker-log.ts'
import { titanFiles } from '#store/file-home.ts'
import { taskFolder } from '../setup/task-folder.ts'

const HOUR = 60 * 60_000
let app: Othrys
let clock = 0
const {
  stallNow,
  observeStallChecks,
} = stallClock({ now: () => clock })

beforeAll(async () => {
  app = await startOthrys({
    stallDelay: 1000,
    stallNow,
  })
})

async function watching() {
  clock = 0
  const titan = await app.titan()
  onTestFinished(async () => {
    await titan.owner({
      args: [
        'titan',
        'remove',
        titan.id,
      ],
    })
  })
  const main = await titan.chat({ text: 'Watch the synthetic work.' })
  await until({
    what: 'the opening turn to finish',
    check: () => main.answered === main.received.length,
  })
  const { worker } = await titan.startTask({ key: 'source' })
  const task = await titan.task({ key: 'source' })
  await until({
    what: 'the start notice to finish before observing worker reports',
    check: () => !(loadTitan({ titanId: titan.id }).state.contextNotes ?? [])
      .some(note => note.wake?.kind === 'started') && main.answered === main.received.length,
  })
  clock = Date.parse(loadTitan({ titanId: titan.id }).state.cards[task.id]!.createdAt!)

  return {
    titan,
    main,
    worker,
    task,
  }
}

const reports = ({
  titan,
  task,
}: {
  titan: Titan
  task: string
}) =>
  (loadTitan({ titanId: titan.id }).state.contextNotes ?? [])
    .filter(note => note.report && note.task === task && note.wake?.kind !== 'started')

const heard = ({ titan }: { titan: Titan }) =>
  app.claude.sessions.filter(session => session.env.OTHRYS_TITAN === titan.id
    && !session.env.OTHRYS_TASK && !session.env.OTHRYS_ACTOR?.startsWith('helper:'))
    .flatMap(session => session.received)

const waitChecks = ({
  titan,
  text,
}: {
  titan: Titan
  text: string
}) =>
  heard({ titan }).filter(input => input.includes('wait recheck:') && input.includes(text))

test(
  'repeated reports update one open item for the same card and topic while paused',
  async () => {
    const {
      titan,
      task,
    } = await watching()
    await titan.owner({
      args: ['pause'],
    })

    for (let revision = 0; revision < 12; revision++) {
      await workerLine({
        titan,
        key: task.id,
        line: `blocked: Synthetic build needs a compiler update ${revision}`,
      })
    }

    expect(reports({
      titan,
      task: task.id,
    })).toHaveLength(1)
    expect(reports({
      titan,
      task: task.id,
    })[0]?.text).toContain('compiler update 11')
    await workerLine({
      titan,
      key:task.id,
      line:'reply: A separate synthetic audit result',
    })
    expect(reports({
      titan,
      task:task.id,
    })).toHaveLength(2)
    await app.restart({ restored: { id: titan.id } })
    expect(reports({
      titan,
      task: task.id,
    })).toHaveLength(2)
    const held=app.claude.plan({
      titan:titan.id,
      match:({text})=>text.includes('compiler update 11'),
      hold:true,
    })
    onTestFinished(()=>held.release())
    const resuming=titan.owner({args:['resume']})
    await until({
      what:'the older report to enter a held turn',
      check:()=>heard({titan}).some(input=>input.includes('compiler update 11')),
    })
    const older = reports({
      titan,
      task: task.id,
    }).find(note => note.topic === 'report:blocked')!
    await workerLine({
      titan,
      key:task.id,
      line:'blocked: Synthetic build needs a compiler update 12',
    })
    held.release()
    await resuming
    await until({
      what:'the newer revision to survive the older turn',
      check: () => heard({ titan }).some(input => input.includes('compiler update 12'))
        && reports({
          titan,
          task: task.id,
        }).some(note => note.topic === 'report:blocked' && note.presented),
    })
    await titan.ownerRefused({
      args: [
        'titan',
        'processed',
        older.id,
      ],
    })
    expect(reports({
      titan,
      task:task.id,
    }).find(note=>note.topic==='report:blocked')?.text).toContain('compiler update 12')
  },
)

test(
  'two different replies from one worker reach Titan in one wake and one processed call closes both',
  async () => {
    const {
      titan,
      task,
    } = await watching()
    await titan.owner({
      args: ['pause'],
    })

    for (const line of [
      'reply: Synthetic export fact one',
      'reply: Synthetic import fact two',
      'reply: Synthetic export fact one',
    ]) {
      await workerLine({
        titan,
        key: task.id,
        line,
      })
    }

    const replies = () => reports({
      titan,
      task: task.id,
    }).filter(note => note.topic === 'report:reply')
    expect(replies()).toHaveLength(1)
    await titan.owner({
      args: ['resume'],
    })
    const wake = await until({
      what: 'one wake carrying both replies',
      check: () => heard({ titan }).find(input => input.includes('Synthetic export fact one')
        && input.includes('Synthetic import fact two')),
    })
    expect(wake).toContain(`- record ${JSON.stringify(replies()[0]!.id)}`)
    expect(replies()[0]!.text.split('\n')).toEqual([
      'reply: Synthetic export fact one',
      'reply: Synthetic import fact two',
    ])
    await titan.owner({
      args: [
        'titan',
        'processed',
        replies()[0]!.id,
      ],
    })
    expect(replies()).toHaveLength(0)
  },
)

test(
  'an item shown to a failed turn survives restart until it is explicitly processed',
  async () => {
    const {
      titan,
      task,
    } = await watching()
    app.claude.plan({
      titan: titan.id,
      match: ({ text }) => text.includes('Result survives a provider failure'),
      claudeTurnError: 'synthetic provider failure',
    })
    await workerLine({
      titan,
      key: task.id,
      line: 'reply: Result survives a provider failure',
    })
    const pending = await until({
      what: 'the open result',
      check: () => reports({
        titan,
        task: task.id,
      }).find(note => note.text.includes('Result survives')),
    })
    await until({
      what: 'the failed wake to be attempted',
      check: () => heard({ titan }).some(input => input.includes('Result survives a provider failure')),
    })
    await until({
      what:'the provider failure to be recorded before restart',
      check:()=>readFileSync(
        join(
          titanFiles({
            home:process.env.OTHRYS_HOME!,
            titan:titan.id,
          }),
          'activity.log',
        ),
        'utf8',
      )
        .trim()
        .split('\n')
        .map(text=>JSON.parse(text))
        .some(entry=>entry.event?.type==='session.observed' && entry.id.endsWith(':failed')),
    })
    await app.restart({ restored: { id: titan.id } })
    expect(reports({
      titan,
      task: task.id,
    }).map(note => note.id)).toContain(pending.id)
    const main = await titan.chat({ text: 'Show the result after the restart.' })
    await until({
      what: 'the owner turn to retain the unprocessed result',
      check: () => main.received.some(input => input.includes('Show the result after the restart.')
      && input.includes('Result survives a provider failure')),
    })
    await titan.owner({
      args: [
        'titan',
        'processed',
        pending.id,
      ],
    })
    expect(reports({
      titan,
      task: task.id,
    }).some(note => note.id === pending.id)).toBe(false)
  },
)

test(
  'an item missed twice gets one reminder then remains on its card without further automatic wakes',
  async () => {
    const {
      titan,
      task,
    } = await watching()
    await workerLine({
      titan,
      key: task.id,
      line: 'reply: An export result still needs handling',
    })
    await workerLine({
      titan,
      key: task.id,
      line: `waiting: Export review until ${new Date(clock + 24 * HOUR).toISOString()}`,
    })
    const attempts = () => heard({ titan }).filter(input => input.includes('<othrys-wake>')
    && input.includes('An export result still needs handling'))
    await until({
      what: 'the initial wake and one reminder',
      check: () => attempts().length === 2,
    })
    await until({
      what: 'the missed result to appear on the card',
      check: () => loadTitan({ titanId: titan.id }).state.cards[task.id]?.attention
        .some(item => item.kind === 'unhandled-update' && item.text?.includes('An export result still needs handling')),
    })
    clock += 5 * HOUR
    await observeStallChecks({ titan })
    expect(attempts()).toHaveLength(2)
    await app.restart({ restored: { id: titan.id } })
    await observeStallChecks({ titan })
    expect(attempts()).toHaveLength(2)
  },
)

test(
  'an item shown to failing turns keeps its reminder until the provider is back, then wakes Titan once',
  async () => {
    const {
      titan,
      task,
    } = await watching()

    for (let attempt = 0; attempt < 3; attempt++) {
      app.claude.plan({
        titan: titan.id,
        match: ({ text }) => text.includes('A result behind a failing provider'),
        claudeTurnError: 'synthetic provider failure',
      })
    }

    await workerLine({
      titan,
      key: task.id,
      line: 'reply: A result behind a failing provider',
    })
    await workerLine({
      titan,
      key: task.id,
      line: `waiting: Provider review until ${new Date(clock + 24 * HOUR).toISOString()}`,
    })
    const attempts = () => app.claude.sessions
      .filter(session => session.env.OTHRYS_TITAN === titan.id
      && !session.env.OTHRYS_TASK && !session.env.OTHRYS_ACTOR?.startsWith('helper:'))
      .flatMap(session => session.received)
      .filter(input => input.includes('A result behind a failing provider'))
    const delivered = () => reports({
      titan,
      task: task.id,
    }).find(note => note.text.includes('A result behind a failing provider'))?.deliveries
    await until({
      what: 'three failed attempts, then one delivery once the provider is back',
      check: () => attempts().length === 4 && delivered() === 2,
    })
    await observeStallChecks({ titan })
    expect(attempts()).toHaveLength(4)
    const [item] = reports({
      titan,
      task: task.id,
    }).filter(note => note.text.includes('A result behind a failing provider'))
    await titan.owner({
      args: [
        'titan',
        'processed',
        item!.id,
      ],
    })
    clock += 5 * HOUR
    await observeStallChecks({ titan })
    expect(attempts()).toHaveLength(4)
  },
)

test(
  'an explicit owner wait stays quiet past its time and is listed with the next owner message',
  async () => {
    const {
      titan,
      task,
    } = await watching()
    const question=await titan.owner({
      args:[
        'task',
        'create',
        '--no-start',
        '--key',
        'owner-question',
        '--title',
        'Choose a format',
      ],
    })
    const attention=await titan.owner({
      args:[
        'task',
        'create',
        '--no-start',
        '--key',
        'owner-attention',
        '--title',
        'Approve an example',
      ],
    })
    const before=heard({titan}).length
    await workerLine({
      titan,
      key:task.id,
      line:'waiting: owner: Feedback on the synthetic export until 2000-01-01T00:00:00Z',
    })
    await workerLine({
      titan,
      key:attention.card.id,
      line:'needs-you: Approve the synthetic example',
    })
    await titan.owner({
      args:[
        'send',
        '--task',
        question.card.id,
        '--to-owner',
        '--actor',
        'titan',
        '--text',
        'Choose the synthetic export format',
      ],
    })
    clock += 5 * HOUR
    await observeStallChecks({ titan })
    expect(heard({ titan })).toHaveLength(before)
    await app.restart({ restored: { id: titan.id } })
    await observeStallChecks({ titan })
    expect(heard({ titan })).toHaveLength(before)
    const main = await titan.chat({ text: 'Show what is waiting for my feedback.' })
    await until({
      what: 'the owner wait to join the owner turn',
      check: () => main.received.some(input => input.includes('Show what is waiting for my feedback.')
      && input.includes('Waiting on the owner') && input.includes('Feedback on the synthetic export')),
    })
    const ownerInput=main.received.find(input=>input.includes('Show what is waiting for my feedback.'))!
    expect(ownerInput).toContain('Approve the synthetic example')
    expect(ownerInput).toContain('Choose the synthetic export format')
    await titan.owner({
      args:[
        'titan',
        'send',
        '--task',
        question.card.id,
        '--text',
        'Use CSV',
      ],
    })
    await workerLine({
      titan,
      key:task.id,
      line:'waiting: Export approved until 2099-01-01T00:00:00Z',
    })
    await workerLine({
      titan,
      key:attention.card.id,
      line:'waiting: Example approved until 2099-01-01T00:00:00Z',
    })
    await titan.chat({text:'Read the cleared owner decisions.'})
    const cleared=main.received.find(input=>input.includes('Read the cleared owner decisions.'))!
    expect(cleared).not.toContain('Waiting on the owner')
  },
)

test(
  'a worker\'s reply, blocker and done line wake Titan while a question to the owner stays open',
  async () => {
    const {
      titan,
      task,
    } = await watching()
    const question = 'Choose the synthetic export format'
    await titan.owner({
      args: [
        'send',
        '--task',
        task.id,
        '--to-owner',
        '--actor',
        'titan',
        '--text',
        question,
      ],
    })

    for (const line of [
      'reply: The synthetic export is ready to publish',
      'blocked: The synthetic registry refuses the upload',
      'done: The synthetic export is published',
    ]) {
      await workerLine({
        titan,
        key: task.id,
        line,
      })
      await until({
        what: `Titan to be woken by "${line}"`,
        check: () => heard({ titan }).some(input => input.includes('<othrys-wake>') && input.includes(line)),
      })
    }

    expect(loadTitan({ titanId: titan.id }).state.cards[task.id]?.needsYou?.text).toBe(question)
  },
)

test(
  'a reply written just before a wait on the owner still wakes Titan',
  async () => {
    const {
      titan,
      task,
    } = await watching()
    const path = prepareWorkerLogFile({ taskId: task.id })
    appendFileSync(
      path,
      'reply: The synthetic import is finished\nneeds-you: Sign in to the synthetic store\n',
    )
    await until({
      what: 'the reply to wake Titan',
      check: () => heard({ titan }).some(input => input.includes('<othrys-wake>')
        && input.includes('The synthetic import is finished')),
    })
    expect(loadTitan({ titanId: titan.id }).state.cards[task.id]?.needsYou?.text).toBe('Sign in to the synthetic store')
  },
)

test.each([
  { newerLine: 'waiting: The synthetic token' },
  { newerLine: 'done: Published without the synthetic registry' },
])(
  'a blocked report right before "$newerLine" reaches Titan once, with that newer line, and closes then',
  async ({ newerLine }) => {
    const {
      titan,
      task,
    } = await watching()
    appendFileSync(
      prepareWorkerLogFile({ taskId: task.id }),
      `blocked: The synthetic registry refuses the upload\n${newerLine}\n`,
    )
    const reported = () => heard({ titan })
      .flatMap(input => input.split('\n'))
      .filter(line => line.startsWith('- record') && line.includes('The synthetic registry refuses the upload'))
    const blocked = () => reports({
      titan,
      task: task.id,
    }).filter(note => note.topic === 'report:blocked')
    await until({
      what: 'Titan to hear the blocked report',
      check: () => reported()[0],
    })
    expect(reported()[0]).toContain(newerLine)
    await until({
      what: 'the report to close after the turn',
      check: () => !blocked().length,
    })
    await titan.chat({ text: 'Anything new?' })
    expect(reported()).toHaveLength(1)
  },
)

test(
  'a blocked report that Titan has heard closes with the next waiting line and wakes nobody again',
  async () => {
    const {
      titan,
      task,
    } = await watching()
    await workerLine({
      titan,
      key: task.id,
      line: 'blocked: The synthetic registry refuses the upload',
    })
    const blocked = () => reports({
      titan,
      task: task.id,
    }).find(note => note.topic === 'report:blocked')
    await until({
      what: 'Titan to have heard the report',
      check: () => blocked()?.shown,
    })
    await workerLine({
      titan,
      key: task.id,
      line: 'waiting: The synthetic token',
    })
    expect(blocked()).toBeUndefined()
    const { received } = await titan.chat({ text: 'Anything new?' })
    expect(received.at(-1)).not.toContain('- record')
  },
)

test(
  'a foreground listener with a future declared wait causes no quiet alarm or helper turn',
  async () => {
    const {
      titan,
      task,
      worker,
    } = await watching()
    await titan.owner({
      args: [
        'settings',
        'set',
        '--json',
        '{"helper":"auto"}',
      ],
    })
    const held = app.claude.plan({
      titan: titan.id,
      match: ({ text }) => text.includes('Listen for review feedback'),
      hold: true,
      partial: 'The synthetic listener is active.',
      tool: {
        id: 'review-listener',
        name: 'Bash',
        input: { command: 'synthetic foreground listener' },
      },
    })
    onTestFinished(() => held.release())
    await titan.owner({
      args: [
        'task',
        'send',
        task.id,
        '--harness',
        'claude',
        '--text',
        'Listen for review feedback',
      ],
    })
    await until({
      what: 'the listener input to start',
      check: () => worker.received.some(text => text.includes('Listen for review feedback')),
    })
    const untilAt = new Date(clock + 24 * HOUR).toISOString()
    await workerLine({
      titan,
      key: task.id,
      line: `waiting: Review page feedback until ${untilAt}`,
    })
    const before = heard({ titan }).length
    clock += 5 * HOUR
    await observeStallChecks({ titan })
    expect(heard({ titan })).toHaveLength(before)
    expect(app.claude.sessions.filter(session => session.env.OTHRYS_TITAN === titan.id
    && session.env.OTHRYS_ACTOR?.startsWith('helper:'))).toHaveLength(0)
    expect(worker.received.filter(text => text.includes('Listen for review feedback'))).toHaveLength(1)
    held.release()
  },
)

test(
  'first start coalesces hundreds of legacy alarms on one card and persists its one wait delivery',
  async () => {
    const {
      titan,
      task,
    } = await watching()
    await titan.owner({
      args: ['pause'],
    })
    await workerLine({
      titan,
      key: task.id,
      line: 'waiting: Synthetic legacy alarm pile-up until 2000-01-01T00:00:00Z',
    })
    const line = await until({
      what: 'the legacy waiting line to be recorded',
      check: () => loadTitan({ titanId: titan.id }).state.cards[task.id]?.workerLog?.latest,
    })
    const alarm = `wait:${task.id}:${line.at}:${line.gen}:${line.off}`
    await app.restart({
      restored: { id: titan.id },
      whileStopped: async () => {
        const path = join(
          taskFolder({ task: task.id }),
          'task.log',
        )
        const entries = readFileSync(
          path,
          'utf8',
        ).trim()
          .split('\n')
          .map(text => JSON.parse(text))
        let n = entries.at(-1).n as number
        const at = new Date(clock - 8 * HOUR).toISOString()
        const legacy = Array.from(
          { length: 300 },
          (
            _,
            index,
          ) => {
            const data = {
              alarm,
              kind: 'wait-lapsed',
              count: index + 1,
              detail: 'Synthetic legacy alarm pile-up',
            }

            return JSON.stringify({
              n: ++n,
              v: 1,
              at,
              by: 'daemon',
              t: 'worker-alarm',
              id: `legacy-alarm-${index}`,
              event: {
                v: 1,
                cardId: task.id,
                actor: 'othrys',
                type: 'task.worker-alarm',
                data,
              },
              change: [
                {
                  path: [
                    'card',
                    'workerAlarm',
                  ],
                  value: {
                    ...data,
                    at,
                  },
                },
              ],
            })
          },
        )
        appendFileSync(
          path,
          `${legacy.join('\n')}\n`,
        )
        appendFileSync(
          path,
          `${JSON.stringify({
            n:++n,
            v:1,
            at,
            by:'daemon',
            t:'legacy-fixture',
            id:'fixture-unconfirmed',
            change:[
              {
                path:[
                  'card',
                  'replies',
                ],
                value:[
                  {
                    id:'missed-reply',
                    state:'delivery_unknown',
                    route:'command',
                  },
                ],
              },
            ],
          })}\n`,
        )
        const titanLog = join(
          titanFiles({
            home:process.env.OTHRYS_HOME!,
            titan:titan.id,
          }),
          'titan.log',
        )
        const last = JSON.parse(readFileSync(
          titanLog,
          'utf8',
        ).trim()
          .split('\n')
          .at(-1)!)
        appendFileSync(
          titanLog,
          `${JSON.stringify({
            n:last.n+1,
            v:1,
            at,
            by:'daemon',
            t:'legacy-fixture',
            id:'fixture-pre-upgrade',
            change:[
              {
                path:[
                  'fields',
                  'contextNotes',
                ],
                value:[
                  ...Array.from(
                    {length:300},
                    (
                      _,
                      index,
                    )=>({
                      id:`legacy-report-${index}`,
                      seq:{native:`${task.id}\0legacy-alarm-${index}`},
                      task:task.id,
                      text:`reply: Synthetic pending result revision ${index}`,
                      from:`worker:${task.id}`,
                      report:true,
                    }),
                  ),
                  {
                    id:'fixture-unconfirmed',
                    seq:{native:`${task.id}\0fixture-unconfirmed`},
                    task:task.id,
                    episode:`unconfirmed:${task.id}:missed-reply`,
                    wake:{
                      kind:'not confirmed',
                      card:task.id,
                      detail:'Synthetic terminal reply was not confirmed',
                    },
                    text:'Synthetic terminal reply was not confirmed',
                    report:true,
                  },
                ],
              },
              {
                path:[
                  'fields',
                  'wakeItemsVersion',
                ],
                remove:true,
              },
            ],
          })}\n`,
        )
      },
    })
    const pending = reports({
      titan,
      task:task.id,
    })
      .filter(note=>note.text.includes('Synthetic pending result'))
    expect(pending).toHaveLength(1)
    expect(pending[0]?.text).toContain('revision 299')
    await titan.owner({
      args: ['resume'],
    })
    await until({
      what: 'one check for the legacy pile-up',
      check: () => waitChecks({
        titan,
        text: 'Synthetic legacy alarm pile-up',
      }).length === 1,
    })
    clock += 5 * HOUR
    await observeStallChecks({ titan })
    await app.restart({ restored: { id: titan.id } })
    await observeStallChecks({ titan })
    expect(reports({
      titan,
      task:task.id,
    }).some(note=>note.wake?.kind==='not confirmed'
      && note.text.includes('Synthetic terminal reply was not confirmed'))).toBe(true)
    expect(waitChecks({
      titan,
      text: 'Synthetic legacy alarm pile-up',
    })).toHaveLength(1)
    await workerLine({
      titan,
      key: task.id,
      line: 'note: Synthetic progress while the reply is unconfirmed',
    })
    await observeStallChecks({ titan })
    expect(reports({
      titan,
      task: task.id,
    }).filter(note => note.wake?.kind === 'not confirmed')).toHaveLength(1)
  },
)

test(
  'a large pending batch delivers each item and its reminder without starving later cards',
  async()=>{
    const {
      titan,
      task,
    }=await watching()
    await workerLine({
      titan,
      key: task.id,
      line: `waiting: Source review until ${new Date(clock + 24 * HOUR).toISOString()}`,
    })
    await titan.owner({args:['pause']})
    const tasks:string[]=[]

    for(let index=0;index<12;index++) {
      const created=await titan.owner({
        args:[
          'task',
          'create',
          '--no-start',
          '--title',
          `Synthetic result ${index}`,
        ],
      })
      tasks.push(created.card.id)
      await workerLine({
        titan,
        key:created.card.id,
        line:`reply: Result ${index}: ${'Synthetic export detail. '.repeat(16)}`,
      })
    }

    await titan.owner({args:['resume']})
    await until({
      what:'all items to receive their finite reminder',
      check:()=>tasks.every(task=>reports({
        titan,
        task,
      }).some(note=>note.deliveries===2)),
    })
    const count=heard({titan}).length
    clock+=5*HOUR
    await observeStallChecks({ titan })
    expect(heard({titan})).toHaveLength(count)
  },
)

test(
  'a helper outcome for a card now waiting on the owner reaches Titan with one reminder and no further wakes',
  async()=>{
    const {
      titan,
      task,
    }=await watching()
    const held=app.claude.plan({
      titan:titan.id,
      match:({text})=>text.includes('Hold the main turn'),
      hold:true,
    })
    onTestFinished(()=>held.release())
    await titan.chat({text:'Hold the main turn while the helper checks.'})
    await titan.owner({
      args:[
        'settings',
        'set',
        '--json',
        '{"helper":"auto"}',
      ],
    })
    app.claude.plan({
      titan:titan.id,
      match:({text})=>text.includes('Granted tasks:'),
      reply:JSON.stringify({
        outcomes:[
          {
            task:task.id,
            audience:'owner',
            silent:false,
            summary:'The synthetic helper result needs a decision.',
          },
        ],
      }),
    })
    await workerLine({
      titan,
      key:task.id,
      line:'blocked: The helper should inspect this synthetic result',
    })
    await until({
      what:'the helper outcome to be saved behind the busy main turn',
      check:()=>(loadTitan({titanId:titan.id}).state.contextNotes??[])
        .some(note=>note.task===task.id && note.helper && !note.shown),
    })
    await workerLine({
      titan,
      key:task.id,
      line:'waiting: owner: Decide on the synthetic helper result until 2000-01-01T00:00:00Z',
    })
    const before=heard({titan}).length
    const outcomes=()=>heard({titan}).filter(input=>
      input.includes('The synthetic helper result needs a decision.'))
    held.release()
    await until({
      what:'the helper outcome and its one reminder',
      check:()=>outcomes().length===2,
    })
    clock+=5*HOUR
    await observeStallChecks({ titan })
    expect(heard({titan})).toHaveLength(before+2)
    await app.restart({restored:{id:titan.id}})
    await observeStallChecks({ titan })
    expect(heard({titan})).toHaveLength(before+2)
  },
)

function saveFinishedAgentChangeOfOlderVersion({ titanId }: { titanId: string }) {
  return withWriter({
    titanId,
    fn: ({ writer }) => applyDecision({
      writer,
      decision: titanEvent({
        state: writer.state,
        cardId: TITAN_CARD,
        meta: {
          at: '2025-11-24T13:44:26Z',
          actor: 'othrys',
        },
        change: {
          type: 'titan.agent-change',
          data: {
            id: 'old-change',
            previous: { harness: 'codex' },
            next: {
              harness: 'claude',
              account: 'claude:test',
              model: 'opus',
            },
            kind: 'agent',
            state: 'finished',
          },
        },
      }),
    }),
  })
}

test(
  'after a restart a worker\'s report wakes Titan on the agent it ran last, not on the one an old version saved',
  async () => {
    const {
      titan,
      task,
    } = await watching()
    await saveFinishedAgentChangeOfOlderVersion({ titanId: titan.id })
    const page = await titan.page()
    await page.send({
      name: 'titan-agent',
      args: [
        JSON.stringify({
          harness: 'codex',
          account: 'codex:test',
        }),
      ],
    })
    page.close()

    for (const text of [
      'Go on with Codex.',
      'And once more.',
    ]) {
      const session = await titan.chat({ text })
      await until({
        what: `Titan to answer "${text}"`,
        check: () => session.answered === session.received.length,
      })
    }

    await app.restart({ restored: { id: titan.id } })
    await workerLine({
      titan,
      key: task.id,
      line: 'reply: The synthetic audit is written',
    })
    const wokenOn = () => ([
      'claude',
      'codex',
    ] as const).filter(harness => app[harness].sessions
      .some(session => session.env.OTHRYS_TITAN === titan.id && !session.env.OTHRYS_TASK
        && !session.env.OTHRYS_ACTOR?.startsWith('helper:')
        && session.received.some(input => input.includes('The synthetic audit is written'))))
    await until({
      what: 'the report to wake Titan',
      check: () => wokenOn().length > 0,
    })
    expect(wokenOn()).toEqual(['codex'])
    expect(readEvents({ titanId: titan.id })
      .flatMap(event => event.type === 'titan.agent-used' ? [event.data.harness] : [])
      .slice(-2)).toEqual([
      'claude',
      'codex',
    ])
  },
)

test(
  'a worker started through its command is queued as a start notice for Titan',
  async () => {
    clock = 0
    const titan = await app.titan()
    const held = app.claude.plan({
      titan: titan.id,
      text: 'Keep working while the command starts.',
      hold: true,
    })
    onTestFinished(() => held.release())
    await titan.chat({ text: 'Keep working while the command starts.' })
    await titan.owner({
      args: [
        'titan',
        'set',
        '--command',
        'true',
      ],
    })
    const created = await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--key',
        'command-start',
        '--title',
        'Command start',
        '--folder',
        titan.folder({ name: 'command-start' }),
      ],
    })
    await titan.owner({
      args: [
        'task',
        'start',
        'command-start',
        '--via',
        'command',
      ],
    })
    const started = () => (loadTitan({ titanId: titan.id }).state.contextNotes ?? [])
      .filter(note => note.wake?.kind === 'started' && note.task === created.card.id)
    expect(started()).toHaveLength(1)
  },
)

test(
  'worker starts join one notice after Titan finishes its current turn',
  async () => {
    clock = 0
    const titan = await app.titan()
    const held = app.claude.plan({
      titan: titan.id,
      text: 'Keep working while tasks start.',
      hold: true,
    })
    onTestFinished(() => held.release())
    const main = await titan.chat({ text: 'Keep working while tasks start.' })
    const before = main.received.length

    const { worker: firstWorker } = await titan.startTask({ key: 'first-start' })
    await titan.startTask({ key: 'second-start' })
    const first = await titan.task({ key: 'first-start' })
    const second = await titan.task({ key: 'second-start' })
    const notices = () => (loadTitan({ titanId: titan.id }).state.contextNotes ?? [])
      .filter(note => note.wake?.kind === 'started')
    expect(notices().map(note => note.task)
      .sort()).toEqual([
      first.id,
      second.id,
    ].sort())
    expect(main.received).toHaveLength(before)

    await titan.owner({
      args: [
        'task',
        'start',
        'first-start',
        '--prompt',
        'Synthetic steering message for the first worker',
      ],
    })
    await until({
      what: 'the attached worker to hear the steering message',
      check: () => firstWorker.received.some(text => text.includes('Synthetic steering message for the first worker')),
    })
    expect(notices()).toHaveLength(2)
    await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--key',
        'unstarted',
        '--title',
        'No worker yet',
      ],
    })
    expect(notices()).toHaveLength(2)

    held.release()
    await until({
      what: 'both starts to reach Titan together',
      check: () => main.received.some(text => text.includes('started:') && text.includes(first.id) && text.includes(second.id)),
    })
    const deliveries = main.received.filter(text => text.includes('started:'))
    expect(deliveries).toHaveLength(1)
    expect(deliveries[0]).toContain('first-start')
    expect(deliveries[0]).toContain('second-start')
    await until({
      what: 'the informational notices to clear after delivery',
      check: () => notices().length === 0,
    })
    await app.restart({ restored: { id: titan.id } })
    const resumed = await titan.chat({ text: 'Check the work after restart.' })
    expect(resumed.received.join('\n')).not.toContain('started:')
  },
)

test(
  'Titan starts and replacing a worker do not queue a start notice',
  async () => {
    clock = 0
    const titan = await app.titan()
    const held = app.claude.plan({
      titan: titan.id,
      text: 'Start known work.',
      hold: true,
    })
    onTestFinished(() => held.release())
    const main = await titan.chat({ text: 'Start known work.' })
    const folder = titan.folder({ name: 'known-start' })
    const created = await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--key',
        'known-start',
        '--title',
        'Known work',
        '--folder',
        folder,
      ],
    })
    await titan.as({ session: main }).run({
      args: [
        'task',
        'start',
        'known-start',
      ],
    })
    const worker = await titan.agent({ cwd: folder })
    await until({
      what: 'the known worker to finish its first turn',
      check: () => worker.answered === 1,
    })
    const notices = () => (loadTitan({ titanId: titan.id }).state.contextNotes ?? []).filter(note => note.wake?.kind === 'started')
    expect(notices()).toEqual([])
    const previous = `claude-code:${worker.id}`
    await titan.owner({
      args: [
        'task',
        'start',
        'known-start',
        '--replace-session',
        previous,
      ],
    })
    const launches = readEvents({
      titanId: titan.id,
      cardId: created.card.id,
    }).filter(event => event.type === 'task.session' && event.data.started)
    expect(launches).toHaveLength(2)
    expect(launches[0]?.actor).toBe('titan')
    expect(launches[1]?.data).toMatchObject({ replaces: previous })
    expect(notices()).toEqual([])
    held.release()
  },
)

test(
  'pending starts and a report survive restart and reach Titan in one turn',
  async () => {
    clock = 0
    const titan = await app.titan()
    const busy = app.claude.plan({
      titan: titan.id,
      text: 'Hold pending restart work.',
      hold: true,
    })
    onTestFinished(() => busy.release())
    await titan.chat({ text: 'Hold pending restart work.' })
    await titan.startTask({ key: 'restart-first' })
    await titan.startTask({ key: 'restart-second' })
    const first = await titan.task({ key: 'restart-first' })
    const second = await titan.task({ key: 'restart-second' })
    await workerLine({
      titan,
      key: first.id,
      line: 'reply: Synthetic pending restart result',
    })
    const pending = () => (loadTitan({ titanId: titan.id }).state.contextNotes ?? [])
      .filter(note => note.wake?.kind === 'started' || note.text.includes('Synthetic pending restart result'))
    expect(pending()).toHaveLength(3)
    await titan.owner({ args: ['pause'] })
    busy.release()
    await app.restart({ restored: { id: titan.id } })
    expect(pending()).toHaveLength(3)
    const batch = app.claude.plan({
      titan: titan.id,
      match: ({ text }) => text.includes('started:') && text.includes('Synthetic pending restart result'),
      hold: true,
    })
    onTestFinished(() => batch.release())
    const resuming = titan.owner({ args: ['resume'] })
    const main = await until({
      what: 'the pending starts and report to arrive together after restart',
      check: () => app.claude.sessions.find(session => session.env.OTHRYS_TITAN === titan.id
      && !session.env.OTHRYS_TASK && session.received.some(text => text.includes('started:')
        && text.includes(first.id) && text.includes(second.id) && text.includes('Synthetic pending restart result'))),
    })
    const messages = main.received.filter(text => text.includes('started:'))
    expect(messages).toHaveLength(1)
    expect(messages[0]).toContain(first.id)
    expect(messages[0]).toContain(second.id)
    expect(messages[0]).toContain('Synthetic pending restart result')
    await titan.as({ session: main }).run({
      args: [
        'titan',
        'processed',
        ...pending().map(note => note.id),
      ],
    })
    batch.release()
    await resuming
    await until({
      what: 'the batched restart turn to finish',
      check: () => main.answered === main.received.length,
    })
    expect(main.received.filter(text => text.includes('started:'))).toHaveLength(1)
    expect(pending()).toEqual([])
  },
)
