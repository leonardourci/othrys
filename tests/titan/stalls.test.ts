// Runs for: apps/server/agents, apps/server/chat, apps/server/github, apps/server/hooks, apps/server/messages, apps/server/routine-helper, apps/server/setup/integrations-cli.ts, apps/server/tasks, apps/server/titan
import { fakeGithubTools } from '../setup/github.ts'
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { beforeAll, expect, onTestFinished, test, vi } from 'vitest'
import { startOthrys, until, type Othrys, type Titan } from '../setup/othrys.ts'
import { useFakeClock } from '../setup/clock.ts'
import { stallClock } from '../setup/stall-clock.ts'
import { workerLine, prepareWorkerLogFile } from '../setup/worker-log.ts'
import { loadTitan } from '#store/store.ts'
import { readEvents } from '#store/event-log.ts'
import { applyDecision } from '#store/decision.ts'
import { withWriter } from '#store/writer.ts'
import { decideReply } from '#messages/reply-rules.ts'
import { TITAN_CARD } from '#titan/identity.ts'
import { titanEvent } from '#titan/titan.ts'
import { readyForReview, type Link } from '#tasks/delivery/model.ts'
import { pullRequestStatus } from '#github/pull-request.ts'
import { processAlarms } from '../setup/process-alarms.ts'
import { createProject } from '../setup/projects.ts'
import { git } from '../setup/upgrade.ts'
import { taskFolder } from '../setup/task-folder.ts'
import { titanFiles } from '#store/file-home.ts'

const MINUTE = 60_000
const FOUR_HOURS = 4 * 60 * MINUTE

let othrys: Othrys
let stallClockOffsetMs = 0
const {
  stallNow,
  observeStallChecks,
} = stallClock({

  now: () => Date.now() + stallClockOffsetMs,
})
let github: string

beforeAll(async () => {
  github = mkdtempSync(join(
    tmpdir(),
    'othrys-stall-github-',
  ))
  mkdirSync(
    join(
      github,
      'o',
      'shop',
    ),
    { recursive: true },
  )
  process.env.OTHRYS_FAKE_GITHUB = github
  Object.assign(
    process.env,
    fakeGithubTools({ answers: 'gh-answers.mjs' }),
  )
  othrys = await startOthrys({
    stallCheckDelay: 250,
    stallNow,
  })
})

const mentions = ({
  received,
  text,
}: {
  received: string[]
  text: string
}) => received.filter(message => message.includes(text)).length

const watchedTitan = async () => {
  stallClockOffsetMs = 0
  const titan = await othrys.titan()
  // Later tests advance the same stall clock and would wake this Titan again.
  onTestFinished(async () => {
    await titan.owner({
      args: [
        'titan',
        'remove',
        titan.id,
      ],
    })
  })
  await titan.owner({
    args: [
      'settings',
      'set',
      '--json',
      '{"reviewMinutes":1}',
    ],
  })
  const main = await titan.chat({ text: 'Watch the workers.' })
  await until({
    what: 'the first turn to finish',
    check: () => main.answered === 1,
  })

  return {
    titan,
    main,
  }
}

const stoppedLine = ({
  titan,
  key,
}: {
  titan: Titan
  key: string
}) => async () => {
  const { id } = await titan.task({ key })

  return `(othrys-task:${id}) stopped: the worker stopped without writing to its worker.log`
}

test(
  'stopped workers share a finite wake, survive restart, and clear after a final report',
  async () => {
    const {
      titan,
      main,
    } = await watchedTitan()
    stallClockOffsetMs = -10 * MINUTE
    const {worker} = await titan.startTask({key:'silent'})
    await titan.startTask({key:'second-silent'})
    const first = await titan.task({key:'silent'})
    const second = await titan.task({key:'second-silent'})
    const stopped = await stoppedLine({
      titan,
      key:'silent',
    })()
    stallClockOffsetMs = MINUTE
    await until({
      what:'both stopped items to get their one reminder',
      check:()=>[
        first,
        second,
      ].every(task=>(loadTitan({titanId:titan.id}).state.contextNotes??[])
        .some(note=>note.task===task.id && note.wake?.kind==='stopped' && note.deliveries===2)),
    })
    expect(main.received.some(text=>text.includes(`othrys-task:${first.id}`)&&text.includes(`othrys-task:${second.id}`))).toBe(true)
    expect(worker.stopReminders).toHaveLength(1)
    const count = mentions({
      received:main.received,
      text:stopped,
    })
    await othrys.restart({restored:titan})
    stallClockOffsetMs += FOUR_HOURS
    await observeStallChecks({ titan })
    expect(mentions({
      received:main.received,
      text:stopped,
    })).toBe(count)
    expect((loadTitan({titanId:titan.id}).state.contextNotes??[])
      .filter(note=>note.wake?.kind==='stopped')).toHaveLength(2)
    await workerLine({
      titan,
      key:'silent',
      line:'done: Export written',
    })
    await until({
      what:'the done report to replace the stopped item',
      check:()=>othrys.claude.sessions.filter(session=>session.env.OTHRYS_TITAN===titan.id)
        .flatMap(session=>session.received)
        .some(text=>text.includes('done: Export written')),
    })
    expect((loadTitan({titanId:titan.id}).state.contextNotes??[])
      .some(note=>note.task===first.id&&note.wake?.kind==='stopped')).toBe(false)
  },
)

test(
  'an untimed wait gets one four-hour check even while a silent turn runs',
  async () => {
    const {
      titan,
      main,
    } = await watchedTitan()
    await createTask({
      titan,
      key: 'parked-wait',
    })
    await workerLine({
      titan,
      key: 'parked-wait',
      line: 'waiting: Leo schedules the backlog work',
    })
    const held = othrys.claude.plan({
      titan: titan.id,
      hold: true,
    })
    onTestFinished(() => held.release())
    await titan.owner({
      args: [
        'task',
        'start',
        'parked-wait',
      ],
    })
    stallClockOffsetMs += 20 * MINUTE
    await observeStallChecks({ titan })
    await titan.chat({ text: 'Read the parked work status.' })
    expect(main.received.some(text => text.includes('stopped:') && text.includes('parked-wait'))).toBe(false)
    stallClockOffsetMs += FOUR_HOURS
    await observeStallChecks({ titan })
    await observeStallChecks({ titan })
    held.release()
    await until({
      what: 'the untimed wait four-hour recheck',
      check: () => main.received.some(text => text.includes('wait recheck:') && text.includes('Leo schedules')),
    })
  },
)

test(
  'done and cancelled cards leave the owner waiting list and do not produce stopped alarms',
  async () => {
    const {
      titan,
      main,
    } = await watchedTitan()
    stallClockOffsetMs = -10 * MINUTE
    const outcomes = [
      'done',
      'cancelled',
    ]
    const tasks = new Map<string, string>()

    for (const outcome of outcomes) {
      const { worker } = await titan.startTask({ key: outcome })
      const { id } = await titan.task({ key: outcome })
      tasks.set(
        outcome,
        id,
      )
      await until({
        what: 'the worker to stop',
        check: () => worker.answered === 1,
      })
      await workerLine({
        titan,
        key: id,
        line: 'waiting: The next sample until 2099-01-01T00:00:00Z',
      })
      await titan.owner({
        args: [
          'send',
          '--task',
          id,
          '--to-owner',
          '--actor',
          'titan',
          '--text',
          'Approve this result',
        ],
      })
    }

    const stopped = ({ received }: { received: string[] }) => outcomes.filter(outcome =>
      received.some(text => text.includes(`(othrys-task:${tasks.get(outcome)}) stopped:`)))
    const waiting = () => outcomes.filter(outcome =>
      loadTitan({ titanId: titan.id }).state.cards[tasks.get(outcome)!]?.needsYou)
    stallClockOffsetMs = 20 * MINUTE
    await observeStallChecks({ titan })
    await titan.chat({ text: 'Read the owner decisions before ending the tasks.' })
    expect(stopped({ received: main.received })).toEqual([])
    expect(waiting()).toEqual(outcomes)

    for (const outcome of outcomes) {
      await titan.owner({
        args: [
          'outcome',
          tasks.get(outcome)!,
          outcome,
        ],
      })
    }

    expect(waiting()).toEqual([])
    await othrys.restart({ restored: titan })
    expect(waiting()).toEqual([])
    stallClockOffsetMs += FOUR_HOURS
    await observeStallChecks({ titan })
    const resumed = await titan.chat({ text: 'Read the remaining owner decisions.' })
    expect(stopped({ received: resumed.received })).toEqual([])
    expect(resumed.received.some(text => text.includes('Waiting on the owner') || text.includes('owner wait:'))).toBe(false)
  },
)

test(
  'a refused turn retains one named item across restart until a real turn runs',
  async () => {
    const {
      titan,
    }=await watchedTitan()
    await createTask({
      titan,
      key:'refused-alarm',
    })
    const task=await titan.task({key:'refused-alarm'})
    othrys.codex.plan({
      titan:titan.id,
      match:({text})=>text.includes('Brief for refused-alarm'),
      refuse:true,
      refusalReason:'Synthetic harness refusal',
    })
    await titan.owner({
      args:[
        'task',
        'start',
        task.id,
        '--harness',
        'codex',
      ],
    })
    const refusal=await until({
      what:'the named refusal to receive its finite reminder',
      check:()=>(loadTitan({titanId:titan.id}).state.contextNotes??[])
        .find(note=>note.task===task.id && note.text.includes('Synthetic harness refusal') && note.deliveries===2),
    })
    await othrys.restart({restored:titan})
    await titan.owner({
      args:[
        'task',
        'hold',
        task.id,
        '--reason',
        'Discuss the refusal',
      ],
    })
    await titan.owner({
      args:[
        'task',
        'release',
        task.id,
      ],
    })
    stallClockOffsetMs+=30*MINUTE
    await observeStallChecks({ titan })
    const retained=(loadTitan({titanId:titan.id}).state.contextNotes??[])
      .filter(note=>note.task===task.id && note.text.includes('Synthetic harness refusal'))
    expect(retained).toHaveLength(1)
    expect(retained[0]?.id).toBe(refusal.id)
    await titan.owner({
      args:[
        'send',
        '--task',
        task.id,
        '--text',
        'Run after the refusal',
      ],
    })
    await until({
      what:'a real turn to resume ordinary stopped detection',
      check:()=>othrys.claude.sessions.filter(session=>session.env.OTHRYS_TITAN===titan.id)
        .flatMap(session=>session.received)
        .some(text=>text.includes(`(othrys-task:${task.id}) stopped: the worker stopped without writing`)),
    })
  },
)
test(
  'idle observations and transcript writes do not postpone the turn-end alarm',
  async () => {
    const {
      titan,
      main,
    } = await watchedTitan()
    stallClockOffsetMs = -10 * MINUTE
    const { worker } = await titan.startTask({ key: 'idle-observations' })
    const task = await titan.task({ key: 'idle-observations' })
    await until({
      what: 'the worker turn to finish',
      check: () => worker.answered === 1,
    })
    const shown = await titan.owner({
      args: [
        'task',
        'show',
        task.id,
        '--full',
      ],
    })
    const agent = shown.task.agent
    await titan.owner({
      args: [
        'push',
        '--key',
        task.id,
        '--file',
        '-',
      ],
      input: JSON.stringify({
        agent,
        activity: 'finished',
      }),
    })
    const changedAt = new Date(Date.now() + 10 * MINUTE)
    utimesSync(
      agent.transcriptPath,
      changedAt,
      changedAt,
    )
    stallClockOffsetMs = MINUTE
    await until({
      what: 'the original turn-end alarm despite later observations',
      check: () => main.received.some(text => text.includes(`(othrys-task:${task.id}) stopped:`)),
    })
  },
)

test(
  'a later note or reply line ends an idle worker\'s wait and exposes its unexplained stop once',
  async () => {
    const {
      titan,
      main,
    } = await watchedTitan()
    const lines = {
      note: 'note: Background progress',
      reply: 'link: https://example.com result\nreply: Published',
    }

    for (const [
      key,
      line,
    ] of Object.entries(lines)) {
      stallClockOffsetMs = 0
      const { worker } = await titan.startTask({ key })
      const { id } = await titan.task({ key })
      const stopped = () => main.received.filter(text => text.includes(`(othrys-task:${id}) stopped:`)).length
      await until({
        what: 'the worker to stop',
        check: () => worker.answered === 1,
      })
      await workerLine({
        titan,
        key,
        line: 'waiting: Background job until 180',
      })
      const before = stopped()
      stallClockOffsetMs = MINUTE
      await observeStallChecks({ titan })
      expect(stopped()).toBe(before)
      await workerLine({
        titan,
        key,
        line,
      })
      await until({
        what: `the ${key} line to expose the unexplained stop`,
        check: () => stopped() > before,
      })
      await until({
        what: 'Titan to finish handling the alarm',
        check: () => main.answered >= main.received.length
          && loadTitan({ titanId: titan.id }).state.cards[TITAN_CARD]?.sessionActivity === 'finished',
      })
      await observeStallChecks({ titan })
      expect((loadTitan({ titanId: titan.id }).state.contextNotes ?? [])
        .filter(note => note.task === id && note.wake?.kind === 'stopped')).toHaveLength(1)
    }
  },
)

test(
  'a working child explains an unknown parent, but idle observations alone do not',
  async () => {
    const {
      titan,
      main,
    } = await watchedTitan()
    stallClockOffsetMs = -10 * MINUTE
    const { worker } = await titan.startTask({ key: 'child-progress' })
    const task = await titan.task({ key: 'child-progress' })
    await until({
      what: 'the parent turn to finish',
      check: () => worker.answered === 1,
    })
    const shown = await titan.owner({
      args: [
        'task',
        'show',
        task.id,
        '--full',
      ],
    })
    const agent = shown.task.agent
    const child = {
      ...agent,
      agentId: 'active-child',
      host: undefined,
    }
    await titan.owner({
      args: [
        'push',
        '--key',
        'active-child',
        '--file',
        '-',
      ],
      input: JSON.stringify({
        agent: child,
        activity: 'working',
      }),
    })
    await titan.owner({
      args: [
        'push',
        '--key',
        task.id,
        '--file',
        '-',
      ],
      input: JSON.stringify({
        agent,
        activity: 'unknown',
      }),
    })
    const before = main.received.length
    stallClockOffsetMs = MINUTE
    await observeStallChecks({ titan })
    expect(main.received.slice(before).some(text => text.includes(`(othrys-task:${task.id}) stopped:`))).toBe(false)
    await titan.owner({
      args: [
        'push',
        '--key',
        'active-child',
        '--file',
        '-',
      ],
      input: JSON.stringify({
        agent: child,
        activity: 'finished',
      }),
    })
    await until({
      what: 'the unknown idle parent to be surfaced',
      check: () => main.received.slice(before).some(text => text.includes(`(othrys-task:${task.id}) stopped:`)),
    })
  },
)

const pushActivity = ({
  titan,
  key,
  agent,
  activity,
}: {
  titan: Titan
  key: string
  agent: unknown
  activity: string
}) => titan.owner({
  args: [
    'push',
    '--key',
    key,
    '--file',
    '-',
  ],
  input: JSON.stringify({
    agent,
    activity,
  }),
})

const childActivity = ({
  titan,
  agentId,
}: {
  titan: Titan
  agentId: string
}) => Object.values(loadTitan({ titanId: titan.id }).state.sessions ?? {})
  .find(session => session.agent.agentId === agentId)?.sessionActivity

const stateText = ({ task }: { task: string }) => readFileSync(
  join(
    taskFolder({ task }),
    'state.md',
  ),
  'utf8',
)

const stateLine = ({ task }: { task: string }) => stateText({ task }).split('\n')
  .find(line => line.startsWith(`- ${task}`))

const staleChildTask = async ({ key }: { key: string }) => {
  const titan = await othrys.titan()
  await titan.startTask({ key })
  const task = await titan.task({ key })
  const agent = (await titan.owner({
    args: [
      'task',
      'show',
      task.id,
      '--full',
    ],
  })).task.agent
  const child = {
    ...agent,
    agentId: `${key}-child`,
    host: undefined,
  }

  return {
    titan,
    task,
    agent,
    child,
  }
}

test(
  'a needs-you card keeps the word of its working session',
  async () => {
    const {
      titan,
      task,
      agent,
    } = await staleChildTask({ key: 'needs-you-working' })
    await pushActivity({
      titan,
      key: task.id,
      agent,
      activity: 'working',
    })
    await workerLine({
      titan,
      key: task.id,
      line: 'needs-you: Which result do you prefer?',
    })
    await until({
      what: 'state.md to show the needs-you card with its working session',
      check: () => stateLine({ task: task.id })?.includes('· needs you · claude-code working'),
    })
  },
)

test.each([
  { activity: 'finished' },
  { activity: 'interrupted' },
])(
  'a sub-agent still working is ended when its root turn is $activity',
  async ({ activity }) => {
    const key = `root-${activity}`
    const {
      titan,
      task,
      agent,
      child,
    } = await staleChildTask({ key })
    await pushActivity({
      titan,
      key: `${key}-child`,
      agent: child,
      activity: 'working',
    })
    await until({
      what: 'the card to read running with a working worker word',
      check: () => stateLine({ task: task.id })?.includes('· running · claude-code working'),
    })
    await pushActivity({
      titan,
      key: task.id,
      agent,
      activity,
    })
    expect(childActivity({
      titan,
      agentId: child.agentId,
    })).toBe('ended')
  },
)

test(
  'a closed card reads done and ends its sub-agents, even when a late hook marks one working again',
  async () => {
    const {
      titan,
      task,
      child,
    } = await staleChildTask({ key: 'closed-stale' })
    await pushActivity({
      titan,
      key: 'closed-stale-child',
      agent: child,
      activity: 'working',
    })
    await titan.owner({
      args: [
        'outcome',
        task.id,
        'done',
      ],
    })
    expect(childActivity({
      titan,
      agentId: child.agentId,
    })).toBe('ended')
    await pushActivity({
      titan,
      key: 'closed-stale-child',
      agent: child,
      activity: 'working',
    })
    expect((await titan.task({ key: 'closed-stale' })).status).toBe('done')
    expect(stateLine({ task: task.id })).toContain('· done ·')
  },
)

test(
  'a restart ends a sub-agent whose root already finished',
  async () => {
    const {
      titan,
      child,
    } = await staleChildTask({ key: 'restart-sweep' })
    await pushActivity({
      titan,
      key: 'restart-sweep-child',
      agent: child,
      activity: 'working',
    })
    await othrys.restart({})
    expect(childActivity({
      titan,
      agentId: child.agentId,
    })).toBe('ended')
    expect((await titan.task({ key: 'restart-sweep' })).status).not.toBe('running')
  },
)

test(
  'a waiting line whose words after until only look like a date has no deadline of its own',
  async () => {
    const titan = await othrys.titan()
    await titan.startTask({ key: 'wait-words' })
    const task = await titan.task({ key: 'wait-words' })
    await workerLine({
      titan,
      key: 'wait-words',
      line: 'waiting: CI on #939 (d2fb1e6, just pushed; its checks show 0/0 until the run starts) and deslop; CI then deslop on #959',
    })
    await until({
      what: 'state.md to show the waiting line',
      check: () => stateText({ task: task.id }).includes('latest: CI on #939'),
    })
    expect(stateText({ task: task.id })).not.toContain('overdue')
  },
)

test.each([
  {
    until: '2020-01-01T00:00:00.000Z',
    overdue: true,
  },
  {
    until: '2999-01-01T00:00:00.000Z',
    overdue: false,
  },
])(
  'state.md marks a waiting line whose until time has passed as overdue: $overdue',
  async ({
    until: waitUntil,
    overdue,
  }) => {
    const titan = await othrys.titan()
    const key = `wait-${overdue}`
    await titan.startTask({ key })
    const task = await titan.task({ key })
    await workerLine({
      titan,
      key,
      line: `waiting: CI is running until it passes until ${waitUntil}`,
    })
    await until({
      what: 'state.md to show the waiting line',
      check: () => stateText({ task: task.id }).includes('latest: CI is running'),
    })
    const text = stateText({ task: task.id })

    if (overdue) {
      expect(text).toContain(`(overdue since ${waitUntil})`)
    } else {
      expect(text).not.toContain('overdue')
    }
  },
)

test(
  'a waiting line from before the latest turn does not excuse its missing report',
  async () => {
    const {
      titan,
      main,
    } = await watchedTitan()
    await createTask({
      titan,
      key: 'old-wait',
    })
    const task = await titan.task({ key: 'old-wait' })
    await workerLine({
      titan,
      key: task.id,
      line: 'waiting: Earlier job until 180',
    })
    await titan.owner({
      args: [
        'task',
        'start',
        task.id,
      ],
    })
    stallClockOffsetMs = MINUTE
    await until({
      what: 'the old wait to trigger a stopped alarm',
      check: () => main.received.some(text => text.includes(`(othrys-task:${task.id}) stopped:`)),
    })
  },
)

test(
  'a restart keeps fresh waits quiet and wakes a deadline that passed while stopped',
  async () => {
    const { titan } = await watchedTitan()
    const keys = [
      'future',
      'open-ended',
      'expired',
    ]
    const tasks = new Map<string, string>()

    for (const key of keys) {
      await titan.startTask({ key })
      const task = await titan.task({ key })
      tasks.set(
        key,
        task.id,
      )
      let line = `waiting: ${key}`

      if (key === 'future') {
        line += ` until ${new Date(Date.now() + FOUR_HOURS).toISOString()}`
      } else if (key === 'expired') {
        line += ' until 5'
      }

      await workerLine({
        titan,
        key,
        line,
      })
    }

    await othrys.restart({
      restored: titan,
      whileStopped: () => {
        stallClockOffsetMs = 6 * MINUTE
      },
    })
    const heard = () => othrys.claude.sessions
      .filter(session => session.env.OTHRYS_TITAN === titan.id)
      .flatMap(session => session.received)
      .flatMap(text => text.split('\n'))
      .filter(line => line.includes('wait recheck:'))
    await until({
      what: 'the deadline that passed while stopped to be rechecked',
      check: () => heard().some(line => line.includes(`(othrys-task:${tasks.get('expired')})`)),
    })
    expect(heard().find(line => line.includes(`(othrys-task:${tasks.get('expired')})`))).toContain('(passed)')
    await observeStallChecks({ titan })
    expect(heard().filter(line => line.includes(`(othrys-task:${tasks.get('expired')})`))).toHaveLength(1)
    expect(heard().some(line => line.includes(`(othrys-task:${tasks.get('future')})`))).toBe(false)
    expect(heard().some(line => line.includes(`(othrys-task:${tasks.get('open-ended')})`))).toBe(false)
  },
)

test.each([
  {helper:'off'},
  {helper:'auto'},
])(
  'ordinary waits get one check per declaration across restart with helper $helper',
  async ({helper}) => {
    const {titan}=await watchedTitan()
    await titan.owner({
      args:[
        'titan',
        'set',
        '--helper',
        helper,
      ],
    })
    const {worker}=await titan.startTask({key:'once-wait'})
    const task=await titan.task({key:'once-wait'})
    await until({
      what:'the worker to finish',
      check:()=>worker.answered===1,
    })
    othrys.claude.plan({
      titan:titan.id,
      match:({text})=>text.includes('Granted tasks:'),
      reply:JSON.stringify({
        outcomes:[
          {
            task:task.id,
            audience:'routine',
            silent:true,
            summary:'The wait is unchanged.',
          },
        ],
      }),
    })
    await workerLine({
      titan,
      key:task.id,
      line:'waiting: Background build until 0',
    })
    const heard=()=>othrys.claude.sessions.filter(session=>session.env.OTHRYS_TITAN===titan.id)
      .flatMap(session=>session.received)
      .filter(text=>text.includes(`(othrys-task:${task.id}) wait recheck:`))
    await until({
      what:'the one wait check',
      check:()=>heard().length===1,
    })
    await until({
      what:'the check turn to finish',
      check:()=>othrys.claude.sessions
        .filter(session=>session.env.OTHRYS_TITAN===titan.id)
        .every(session=>session.answered===session.received.length),
    })
    await othrys.restart({restored:titan})
    stallClockOffsetMs+=FOUR_HOURS
    await observeStallChecks({ titan })
    expect(heard()).toHaveLength(1)
    othrys.claude.plan({
      titan:titan.id,
      match:({text})=>text.includes('Granted tasks:'),
      reply:JSON.stringify({
        outcomes:[
          {
            task:task.id,
            audience:'routine',
            silent:true,
            summary:'The new wait is unchanged.',
          },
        ],
      }),
    })
    await workerLine({
      titan,
      key:task.id,
      line:'waiting: A new build until 0',
    })
    await until({
      what:'the new declaration to get its own check',
      check:()=>heard().some(text=>text.includes('A new build')),
    })
    expect(heard()).toHaveLength(2)
  },
)

test(
  'routine stopped work stays with the helper and a failed helper batch has finite delivery',
  async () => {
    const {
      titan,
      main,
    } = await watchedTitan()
    await titan.owner({
      args: [
        'titan',
        'set',
        '--helper',
        'auto',
      ],
    })
    await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--title',
        'Task routine-stop',
        '--key',
        'routine-stop',
        '--folder',
        titan.folder({ name: 'routine-stop' }),
      ],
    })
    const task = await titan.task({ key: 'routine-stop' })
    othrys.claude.plan({
      titan: titan.id,
      match: ({ text }) => text.includes('Granted tasks:') && text.includes(`othrys-task:${task.id}`),
      reply: JSON.stringify({
        outcomes: [
          {
            task: task.id,
            status: 'still_waiting',
            summary: 'Nudged the worker to report.',
          },
        ],
      }),
    })
    await titan.owner({
      args: [
        'task',
        'start',
        'routine-stop',
      ],
    })

    stallClockOffsetMs = MINUTE
    const granted = await until({
      what: 'the helper to take the stopped worker',
      check: () => Object.values(loadTitan({ titanId: titan.id }).state.helper?.runs ?? {})
        .find(run => run.tasks.includes(task.id)),
    })
    expect(granted).toBeDefined()
    await until({
      what:'the helper outcome to retain its source item',
      check:()=>(loadTitan({titanId:titan.id}).state.contextNotes??[])
        .some(note=>note.task===task.id && note.wake?.kind==='stopped' && note.helperAttempted),
    })
    await observeStallChecks({ titan })
    expect(main.received.some(message => message.includes(`(othrys-task:${task.id}) stopped:`))).toBe(false)
    othrys.claude.plan({
      titan:titan.id,
      match:({text})=>text.includes('Granted tasks:'),
      claudeTurnError:'Synthetic helper failure',
    })
    await workerLine({
      titan,
      key:task.id,
      line:'blocked: Check the synthetic helper failure path',
    })
    await until({
      what:'the failed helper batch to reach Titan',
      check:()=>main.received.some(text=>text.includes('routine helper handed back')&&text.includes('Synthetic helper failure')),
    })
    await until({
      what:'the unresolved source item to receive its finite reminder',
      check:()=>(loadTitan({titanId:titan.id}).state.contextNotes??[])
        .some(note=>note.task===task.id && note.text.includes('Check the synthetic helper failure path') && note.deliveries===2),
    })
    const delivered=main.received.length
    await othrys.restart({restored:titan})
    stallClockOffsetMs+=FOUR_HOURS
    await observeStallChecks({ titan })
    expect(main.received).toHaveLength(delivered)
  },
)

const REMINDER = 'You are ending your turn without a final line in '

const createTask = async ({
  titan,
  key,
}: {
  titan: Titan
  key: string
}) => {
  const folder = titan.folder({ name: key })
  await titan.owner({
    args: [
      'task',
      'create',
      '--no-start',
      '--title',
      `Task ${key}`,
      '--key',
      key,
      '--folder',
      folder,
      '--brief',
      `Brief for ${key}`,
    ],
  })

  return folder
}

test(
  'a Claude worker reports to Titan after a reminder and avoids the stall alarm',
  async () => {
    const {
      titan,
      main,
    } = await watchedTitan()
    const folder = await createTask({
      titan,
      key: 'reminded',
    })
    const task = await titan.task({ key: 'reminded' })
    const log = prepareWorkerLogFile({ taskId: task.id })
    othrys.claude.plan({
      match: ({ text }) => text.includes('Brief for reminded'),
      reminded: async () => appendFileSync(
        log,
        'done: Export written\n',
      ),
    })
    await titan.owner({
      args: [
        'task',
        'start',
        'reminded',
      ],
    })
    const worker = await titan.agent({ cwd: folder })
    await until({
      what: 'the worker to end its reminded turn',
      check: () => worker.answered === 1,
    })
    expect(worker.stopReminders).toEqual([expect.stringContaining(log)])

    await until({
      what: 'Titan to hear the done line',
      check: () => main.received.some(message => message.includes('done: Export written')),
    })
    stallClockOffsetMs += MINUTE
    await observeStallChecks({ titan })
    expect(main.received.some(message => message.includes(`(othrys-task:${task.id}) stopped:`))).toBe(false)
  },
)

test(
  'a worker that writes a done, waiting, needs-you or blocked line just before it stops is not sent back',
  async () => {
    const { titan } = await watchedTitan()

    for (const line of [
      'done: Export written',
      'waiting: CI',
      'needs-you: Choose a format',
      'blocked: Missing input',
    ]) {
      const key = `reported-${line.split(':')[0]}`
      const folder = await createTask({
        titan,
        key,
      })
      const task = await titan.task({ key })
      const log = prepareWorkerLogFile({ taskId: task.id })
      othrys.claude.plan({
        match: ({ text }) => text.includes(`Brief for ${key}`),
        beforeStop: () => appendFileSync(
          log,
          `${line}\n`,
        ),
      })
      await titan.owner({
        args: [
          'task',
          'start',
          key,
        ],
      })
      const worker = await titan.agent({ cwd: folder })
      await until({
        what: 'the worker to end its turn',
        check: () => worker.answered === 1,
      })
      expect({
        line,
        reminders: worker.stopReminders,
      }).toEqual({
        line,
        reminders: [],
      })
    }
  },
)

test(
  'a turn the owner started also needs a final status line',
  async () => {
    const { titan } = await watchedTitan()
    const { worker } = await titan.startTask({ key: 'chatted' })
    expect(worker.stopReminders).toHaveLength(1)

    await titan.owner({
      args: [
        'reply',
        'chatted',
        '--text',
        'Which file are you on?',
      ],
    })
    await until({
      what: 'the worker to answer the owner',
      check: () => worker.answered === 2,
    })
    expect(worker.stopReminders).toHaveLength(2)
  },
)

test(
  'a Codex worker ending its turn without a final line gets one follow-up turn, and the stopped alarm stays the backstop',
  async () => {
    const {
      titan,
      main,
    } = await watchedTitan()
    const folder = await createTask({
      titan,
      key: 'codex-silent',
    })
    await titan.owner({
      args: [
        'task',
        'start',
        'codex-silent',
        '--harness',
        'codex',
      ],
    })
    const worker = await titan.agent({ cwd: folder })
    const task = await titan.task({ key: 'codex-silent' })
    await until({
      what: 'the follow-up turn to end',
      check: () => worker.answered === 2,
    })
    stallClockOffsetMs = MINUTE
    await until({
      what: 'Titan to hear that the reminded worker stopped',
      check: () => main.received.some(message => message.includes(`(othrys-task:${task.id}) stopped:`)),
    })
    expect(worker.received).toHaveLength(2)
    expect(worker.received[1]).toContain(REMINDER)
    expect(worker.answered).toBe(2)
  },
)

const startInProject = async ({
  titan,
  key,
  landing,
}: {
  titan: Titan
  key: string
  landing: 'branch' | 'pr'
}) => {
  await createProject({
    titan,
    landing,
    name: key,
  })
  await titan.owner({
    args: [
      'task',
      'create',
      '--no-start',
      '--title',
      `Task ${key}`,
      '--key',
      key,
      '--project',
      key,
    ],
  })
  const started = await titan.owner({
    args: [
      'task',
      'start',
      key,
    ],
  })
  const copy = started.agent.folder as string
  // This hook runs first because unlanded work in the copy blocks Titan removal.
  onTestFinished(() => rmSync(
    copy,
    {
      recursive: true,
      force: true,
    },
  ))
  await titan.agent({ cwd: copy })

  return copy
}

const commit = ({ copy }: { copy: string }) => {
  writeFileSync(
    join(
      copy,
      'export.txt',
    ),
    'export\n',
  )
  git({
    cwd: copy,
    args: [
      'add',
      '.',
    ],
  })
  git({
    cwd: copy,
    args: [
      'commit',
      '-q',
      '-m',
      'export',
    ],
  })

  return git({
    cwd: copy,
    args: [
      'rev-parse',
      'HEAD',
    ],
  }).trim()
}

test(
  'a pull request task gives Titan its latest done line with what git shows is missing in its copy',
  async () => {
    const {
      titan,
      main,
    } = await watchedTitan()
    const copy = await startInProject({
      titan,
      key: 'pushless',
      landing: 'pr',
    })
    const head = commit({ copy })
    git({
      cwd: copy,
      args: [
        'config',
        'status.showUntrackedFiles',
        'no',
      ],
    })
    writeFileSync(
      join(
        copy,
        'draft.txt',
      ),
      'draft\n',
    )
    await workerLine({
      titan,
      key: 'pushless',
      line: 'done: Export written',
    })

    const done = 'done: Export written. Git: '
    const heard = await until({
      what: 'Titan to hear the checked done line',
      check: () => main.received.find(message => message.includes(done)),
    })
    expect(heard).toContain(`${done}uncommitted changes in the copy; head ${head.slice(
      0,
      7,
    )} is on no origin branch; no pull request is linked`)

    git({
      cwd: copy,
      args: [
        'push',
        '-q',
        'origin',
        'HEAD:refs/heads/export',
      ],
    })
    await workerLine({
      titan,
      key: 'pushless',
      line: 'done: Export pushed\ndone: Export ready for review',
    })
    await until({
      what: 'Titan to hear the next done line from the same append',
      check: () => main.received.some(message => message.includes('done: Export ready for review. Git: uncommitted changes in the copy; no pull request is linked')),
    })
    expect((loadTitan({titanId:titan.id}).state.contextNotes??[])
      .filter(note=>note.text.includes('done: Export ready for review'))).toHaveLength(1)
    expect(readEvents({titanId:titan.id}).some(event =>
      event.type === 'task.done-checked' && event.data.text === 'Export pushed')).toBe(true)
  },
)

test(
  'a done line from a branch task with its work committed tells Titan nothing is missing',
  async () => {
    const {
      titan,
      main,
    } = await watchedTitan()
    const copy = await startInProject({
      titan,
      key: 'committed',
      landing: 'branch',
    })
    const head = commit({ copy })
    await workerLine({
      titan,
      key: 'committed',
      line: 'done: Export committed',
    })
    await until({
      what: 'Titan to hear the checked done line',
      check: () => main.received.some(message => message.includes(`done: Export committed. Git: nothing missing at ${head.slice(
        0,
        7,
      )}`)),
    })
  },
)

test(
  'an unfinished done report respects reviewMinutes and has finite delivery until an outcome',
  async () => {
    const {
      titan,
      main,
    } = await watchedTitan()
    await titan.startTask({ key: 'unreviewed' })
    const task = await titan.task({ key: 'unreviewed' })
    await workerLine({
      titan,
      key: 'unreviewed',
      line: 'done: Export written',
    })
    await until({
      what: 'Titan to hear the done line',
      check: () => main.received.some(message => message.includes('done: Export written')),
    })
    const noOutcome = `(othrys-task:${task.id}) no outcome: the worker said "done: Export written" and the task has no outcome yet`
    await observeStallChecks({ titan })
    expect(mentions({
      received: main.received,
      text: noOutcome,
    })).toBe(0)

    await titan.owner({
      args: [
        'settings',
        'set',
        '--json',
        '{"reviewMinutes":0}',
      ],
    })
    stallClockOffsetMs += MINUTE
    await observeStallChecks({ titan })
    expect(mentions({
      received: main.received,
      text: noOutcome,
    })).toBe(0)
    await titan.owner({
      args: [
        'settings',
        'set',
        '--json',
        '{"reviewMinutes":1}',
      ],
    })
    await until({
      what: 'the done line to come back after the recheck interval',
      check: () => mentions({
        received: main.received,
        text: noOutcome,
      }) === 1,
    })

    await observeStallChecks({ titan })
    stallClockOffsetMs += MINUTE
    await until({
      what: 'the one reminder for the unfinished outcome',
      check: () => mentions({
        received: main.received,
        text: noOutcome,
      }) === 2,
    })

    stallClockOffsetMs += FOUR_HOURS
    await observeStallChecks({ titan })
    expect(mentions({
      received:main.received,
      text:noOutcome,
    })).toBe(2)

    await titan.owner({
      args: [
        'outcome',
        'unreviewed',
        'done',
        '--note',
        'Export written',
        '--actor',
        'titan',
      ],
    })
    stallClockOffsetMs += 2 * MINUTE
    await observeStallChecks({ titan })
    expect(mentions({
      received: main.received,
      text: noOutcome,
    })).toBe(2)
  },
)

const startHeld = async ({
  titan,
  key,
  tool,
  thinks,
  harness = 'claude',
}: {
  titan: Titan
  key: string
  thinks?(): boolean
  harness?: 'claude' | 'codex' | 'pi'
  tool?: {
    id: string
    name: string
    input: Record<string, unknown>
  }
}) => {
  const folder = await createTask({
    titan,
    key,
  })
  othrys[harness].plan({
    match: ({ text }) => text.includes(`Brief for ${key}`),
    hold: true,
    tool,
    thinks,
  })
  await titan.owner({
    args: [
      'task',
      'start',
      key,
      '--harness',
      harness,
    ],
  })
  const task = await titan.task({ key })
  const worker = await titan.agent({ cwd: folder })
  await until({
    what: `${key} to receive its brief`,
    check: () => worker.received.length > 0,
  })

  const quiet = `(othrys-task:${task.id}) quiet: the worker has been working with no sign of life`

  return {
    folder,
    task: task.id,
    quiet,
    // KEEP: Titan may hear one open alarm twice; a second alarm would name a longer silence.
    alarms: ({ main }: { main: { received: string[] } }) => new Set(main.received
      .flatMap(message => message.split(quiet).slice(1))
      .map(rest => /^ for \d+ s/.exec(rest)?.[0])).size,
  }
}

test(
  'a quiet worker whose folder is being written, as during a long test run, is not escalated until 4 hours of quiet',
  async () => {
    const {
      titan,
      main,
    } = await watchedTitan()
    stallClockOffsetMs = -FOUR_HOURS
    onTestFinished(() => {
      stallClockOffsetMs = 0
    })
    const testing = await startHeld({
      titan,
      key: 'testing',
    })
    const resting = await startHeld({
      titan,
      key: 'resting',
    })
    const results = join(
      testing.folder,
      'test-results.json',
    )
    writeFileSync(
      results,
      '{}\n',
    )
    const writtenAt = new Date(statSync(results).mtimeMs + 1000)
    utimesSync(
      results,
      writtenAt,
      writtenAt,
    )
    stallClockOffsetMs = 5 * MINUTE

    await until({
      what: 'the quiet alarm for the worker whose folder stays unchanged',
      check: () => mentions({
        received: main.received,
        text: resting.quiet,
      }) > 0,
    })
    expect(mentions({
      received: main.received,
      text: testing.quiet,
    })).toBe(0)

    await until({
      what: 'Titan to finish its turn, so the next alarm is not held behind it',
      check: () => main.answered === main.received.length,
    })
    stallClockOffsetMs += FOUR_HOURS
    const escalated = await until({
      what: 'the alarm for the writing worker once its quiet has lasted 4 hours',
      check: () => main.received.find(message => message.includes(testing.quiet)),
    })
    const testingAlarm = escalated.split('\n').find(line => line.includes(testing.quiet))
    expect(testingAlarm).toContain('its folder was last written')
  },
)

test(
  'a silent worker without a busy signal gets 15 minutes, and then one alarm',
  async () => {
    const {
      titan,
      main,
    } = await watchedTitan()
    const { alarms } = await startHeld({
      titan,
      key: 'silent-codex',
      harness: 'codex',
    })
    stallClockOffsetMs = 14 * MINUTE
    await observeStallChecks({ titan })
    expect(alarms({ main })).toBe(0)
    stallClockOffsetMs = 16 * MINUTE
    await until({
      what: 'the alarm for the worker that stays silent',
      check: () => alarms({ main }) > 0,
    })
    stallClockOffsetMs += 16 * MINUTE
    await observeStallChecks({ titan })
    expect(alarms({ main })).toBe(1)
  },
)

test.each([
  { harness: 'claude' as const },
  { harness: 'pi' as const },
])(
  'a $harness worker that shows it is thinking raises nothing, and one whose thinking goes silent raises an alarm after four minutes',
  async ({ harness }) => {
    const {
      titan,
      main,
    } = await watchedTitan()
    const clock = useFakeClock({ dateOnly: true })
    let thinks = true
    const { alarms } = await startHeld({
      titan,
      key: `thinking-${harness}`,
      harness,
      thinks: () => thinks,
    })

    for (let minutes = 0; minutes < 30; minutes += 3) {
      clock.advance({ ms: 3 * MINUTE })
      await observeStallChecks({ titan })
    }

    expect(alarms({ main })).toBe(0)
    thinks = false
    clock.advance({ ms: 5 * MINUTE })
    await until({
      what: 'the alarm for the thinking that went silent',
      check: () => alarms({ main }) === 1,
    })
  },
)

test(
  'a worker in one thinking step for over an hour raises an alarm although it still shows it',
  async () => {
    const {
      titan,
      main,
    } = await watchedTitan()
    const clock = useFakeClock({ dateOnly: true })
    // KEEP: The folder's real file times must lie before the thinking step.
    clock.advance({ ms: MINUTE })
    const { task } = await startHeld({
      titan,
      key: 'endless-thinking',
      thinks: () => true,
    })
    const alarm = `(othrys-task:${task}) quiet: the worker has been in one thinking step`
    const alarms = () => mentions({
      received: main.received,
      text: alarm,
    })

    for (let minutes = 0; minutes < 57; minutes += 3) {
      clock.advance({ ms: 3 * MINUTE })
      await observeStallChecks({ titan })
    }

    expect(alarms()).toBe(0)

    for (let round = 0; round < 3; round++) {
      clock.advance({ ms: 3 * MINUTE })
      await observeStallChecks({ titan })
    }

    await until({
      what: 'the alarm for the endless thinking step',
      check: () => alarms() > 0,
    })
  },
)

test(
  'a worker that stops without saying why reaches Titan after half a minute, also when its process died',
  async () => {
    const {
      titan,
      main,
    } = await watchedTitan()
    const clock = useFakeClock({ dateOnly: true })
    const {
      folder,
      task,
    } = await startHeld({
      titan,
      key: 'dead-process',
    })
    await titan.startTask({ key: 'just-stopped' })
    const stopped = await stoppedLine({
      titan,
      key: 'just-stopped',
    })()
    const worker = await titan.agent({ cwd: folder })
    await worker.die!({ code: 1 })
    await until({
      what: 'the card to stop showing a running worker',
      check: async () => (await titan.task({ key: 'dead-process' })).status !== 'running',
    })
    const heard = ({ text }: { text: string }) => mentions({
      received: main.received,
      text,
    }) > 0
    const dead = `(othrys-task:${task}) stopped:`
    clock.advance({ ms: 20_000 })
    await observeStallChecks({ titan })
    expect(heard({ text: stopped })).toBe(false)
    expect(heard({ text: dead })).toBe(false)
    clock.advance({ ms: 15_000 })
    await until({
      what: 'Titan to hear of both stopped workers',
      check: () => heard({ text: stopped }) && heard({ text: dead }),
    })
  },
)

test(
  'a worker the owner stopped is not reported within the first minutes',
  async () => {
    const {
      titan,
      main,
    } = await watchedTitan()
    const { task } = await startHeld({
      titan,
      key: 'stopped-by-owner',
    })
    await titan.owner({
      args: [
        'task',
        'stop',
        'stopped-by-owner',
      ],
    })
    await until({
      what: 'the card to stop showing a running worker',
      check: async () => (await titan.task({ key: 'stopped-by-owner' })).status !== 'running',
    })
    const alarm = `(othrys-task:${task}) stopped:`
    const heard = () => main.received.some(message => message.includes(alarm))
    stallClockOffsetMs = 3 * MINUTE
    await observeStallChecks({ titan })
    expect(heard()).toBe(false)
    stallClockOffsetMs = 5 * MINUTE
    await until({
      what: 'Titan to hear of the worker that stays stopped',
      check: heard,
    })
  },
)

test(
  'a worker inside one tool call wakes Titan only after an hour',
  async () => {
    const {
      titan,
      main,
    } = await watchedTitan()
    const { task } = await startHeld({
      titan,
      key: 'stuck-tool',
      tool: {
        id: 'stuck-command',
        name: 'Bash',
        input: { command: 'synthetic endless command' },
      },
    })
    const alarm = `(othrys-task:${task}) quiet: the worker has been inside one tool call`
    stallClockOffsetMs = 59 * MINUTE
    await observeStallChecks({ titan })
    expect(mentions({
      received: main.received,
      text: alarm,
    })).toBe(0)
    stallClockOffsetMs = 61 * MINUTE
    await until({
      what: 'the alarm for the endless tool call',
      check: () => mentions({
        received: main.received,
        text: alarm,
      }) > 0,
    })
  },
)

const askOwner = ({
  titan,
  task,
}: {
  titan: Titan
  task: string
}) => titan.owner({
  args: [
    'send',
    '--task',
    task,
    '--to-owner',
    '--actor',
    'titan',
    '--text',
    'Which sample comes first?',
  ],
})

const openQuestion = ({
  titan,
  task,
}: {
  titan: Titan
  task: string
}) => loadTitan({ titanId: titan.id }).state.cards[task]?.needsYou?.text

test(
  'a worker that stops without a final line, although reminded, wakes Titan while a question to the owner is open',
  async () => {
    const {
      titan,
      main,
    } = await watchedTitan()
    stallClockOffsetMs = -10 * MINUTE
    const folder = await createTask({
      titan,
      key: 'stopped-beside-question',
    })
    const { id } = await titan.task({ key: 'stopped-beside-question' })
    await askOwner({
      titan,
      task: id,
    })
    await titan.owner({
      args: [
        'task',
        'start',
        id,
      ],
    })
    const worker = await titan.agent({ cwd: folder })
    await until({
      what: 'the worker to stop',
      check: () => worker.answered === 1,
    })
    stallClockOffsetMs = MINUTE
    await until({
      what: 'the stopped worker to wake Titan',
      check: () => main.received.some(text => text.includes(`(othrys-task:${id}) stopped:`)),
    })
    expect(worker.stopReminders).toHaveLength(1)
    expect(openQuestion({
      titan,
      task: id,
    })).toBe('Which sample comes first?')
  },
)

test(
  'a worker that hangs in the middle of a turn wakes Titan while a question to the owner is open',
  async () => {
    const {
      titan,
      main,
    } = await watchedTitan()
    stallClockOffsetMs = -10 * MINUTE
    const {
      task,
      quiet,
    } = await startHeld({
      titan,
      key: 'hung-beside-question',
    })
    await askOwner({
      titan,
      task,
    })
    stallClockOffsetMs = 5 * MINUTE
    await until({
      what: 'the hung worker to wake Titan',
      check: () => main.received.some(text => text.includes(quiet)),
    })
    expect(openQuestion({
      titan,
      task,
    })).toBe('Which sample comes first?')
  },
)

test(
  'a refused turn wakes Titan while a question to the owner is open',
  async () => {
    const {
      titan,
      main,
    } = await watchedTitan()
    await createTask({
      titan,
      key: 'refused-beside-question',
    })
    const { id } = await titan.task({ key: 'refused-beside-question' })
    await askOwner({
      titan,
      task: id,
    })
    othrys.codex.plan({
      titan: titan.id,
      match: ({ text }) => text.includes('Brief for refused-beside-question'),
      refuse: true,
      refusalReason: 'Synthetic harness refusal',
    })
    await titan.owner({
      args: [
        'task',
        'start',
        id,
        '--harness',
        'codex',
      ],
    })
    await until({
      what: 'the refused turn to wake Titan',
      check: () => main.received.some(text => text.includes(`(othrys-task:${id}) stopped: the harness refused the turn`)),
    })
    expect(openQuestion({
      titan,
      task: id,
    })).toBe('Which sample comes first?')
  },
)

test(
  'a message a worker never confirmed wakes Titan while a question to the owner is open',
  async () => {
    const {
      titan,
      main,
    } = await watchedTitan()
    await createTask({
      titan,
      key: 'unconfirmed-beside-question',
    })
    const { id } = await titan.task({ key: 'unconfirmed-beside-question' })
    await askOwner({
      titan,
      task: id,
    })
    const reply = 'synthetic-unconfirmed'
    await withWriter({
      titanId: titan.id,
      fn: ({ writer }) => {
        applyDecision({
          writer,
          decision: decideReply({
            state: writer.state,
            ref: id,
            data: {
              reply,
              route: 'command',
              state: 'delivery_unknown',
              text: 'Synthetic instruction',
            },
            meta: {
              at: '2026-01-05T10:00:00.000Z',
              actor: 'othrys',
            },
          }),
        })
        applyDecision({
          writer,
          decision: titanEvent({
            state: writer.state,
            cardId: TITAN_CARD,
            meta: {
              at: '2026-01-05T10:00:00.000Z',
              actor: 'othrys',
            },
            change: {
              type: 'titan.wakes-observed',
              data: {
                checked: [id],
                items: [
                  {
                    card: id,
                    episode: `unconfirmed:${id}:${reply}`,
                    reason: {
                      card: id,
                      kind: 'not confirmed',
                      detail: 'the message "Synthetic instruction" never showed up',
                    },
                    checkOnce: false,
                  },
                ],
              },
            },
          }),
        })
      },
    })
    await until({
      what: 'the unconfirmed message to wake Titan',
      check: () => main.received.some(text => text.includes(`(othrys-task:${id}) not confirmed:`)),
    })
    expect(openQuestion({
      titan,
      task: id,
    })).toBe('Which sample comes first?')
  },
)

const refreshPullRequest = async ({
  titan,
  key,
  checks,
  comments,
  head,
}: {
  titan: Titan
  key: string
  checks: string
  comments?: number
  head?: string
}) => {
  await titan.owner({
    args: [
      'task',
      'refresh-links',
      key,
    ],
  })

  return await until({
    what: `${key}'s pull request observation to refresh`,
    check: async () => {
      const { task } = await titan.owner({
        args: [
          'task',
          'show',
          key,
          '--full',
        ],
      })

      return task.links.find((link: Link) =>
        link.checks === checks && (comments === undefined || link.comments === comments)
        && (head === undefined || link.checksHead === head))
    },
  })
}

const stalledPullRequest = async ({
  titan,
  number,
  draft,
  checks,
  existingTask,
}: {
  titan: Titan
  number: number
  draft: boolean
  checks: string
  existingTask?: string
}) => {
  const key = existingTask ?? `pr-${number}`
  const file = join(
    github,
    'o',
    'shop',
    `${number}.json`,
  )
  writeFileSync(
    file,
    JSON.stringify({
      state: 'open',
      draft,
      checks,
    }),
  )

  if (existingTask === undefined) {
    await titan.startTask({ key })
  }

  await titan.owner({
    args: [
      'link',
      key,
      '--url',
      `https://github.com/o/shop/pull/${number}`,
    ],
  })
  await refreshPullRequest({
    titan,
    key,
    checks,
  })

  return {
    key,
    file,
  }
}

test.each([
  {
    number: 801,
    state: 'merged',
    byTitan: true,
  },
  {
    number: 803,
    state: 'merged',
    byTitan: false,
  },
  {
    number: 805,
    state: 'closed',
    byTitan: false,
  },
])(
  'checks queued before PR $number becomes $state (Titan merge: $byTitan) are withdrawn, while another open PR still wakes Titan',
  async ({
    number,
    state,
    byTitan,
  }) => {
    const { titan } = await watchedTitan()
    const {
      key,
      file,
    } = await stalledPullRequest({
      titan,
      number,
      draft: true,
      checks: '1 passed, 0 failed, 1 total',
    })
    const task = await titan.task({ key })
    const url = `https://github.com/o/shop/pull/${number}`
    const openUrl = `https://github.com/o/shop/pull/${number + 1}`
    await workerLine({
      titan,
      key,
      line: 'waiting: review feedback until 90',
    })
    await titan.owner({ args: ['pause'] })
    const checksItems = () => (loadTitan({ titanId: titan.id }).state.contextNotes ?? [])
      .filter(note => note.task === task.id && note.wake?.kind === 'checks')

    writeFileSync(
      file,
      JSON.stringify({
        state: 'open',
        draft: false,
        checks: '1 passed, 0 failed, 1 total',
      }),
    )
    await titan.owner({
      args: [
        'task',
        'refresh-links',
        key,
      ],
    })
    await until({
      what: 'readying the green draft to queue its check result',
      check: () => checksItems().some(note => note.wake?.pullRequestUrl === url),
    })
    await stalledPullRequest({
      titan,
      existingTask: key,
      number: number + 1,
      draft: false,
      checks: '1 passed, 0 failed, 1 total',
    })
    await until({
      what: 'the other open pull request to queue its green result',
      check: () => checksItems().some(note => note.wake?.pullRequestUrl === openUrl),
    })

    const legacyChecks = checksItems()
    expect(legacyChecks).toHaveLength(2)

    if (byTitan) {
      await titan.owner({
        args: [
          'task',
          'merge',
          key,
          '--url',
          url,
          '--actor',
          'titan',
        ],
      })
    } else {
      writeFileSync(
        file,
        JSON.stringify({
          state,
          draft: false,
          checks: '1 passed, 0 failed, 1 total',
        }),
      )
      await titan.owner({
        args: [
          'task',
          'refresh-links',
          key,
        ],
      })
    }

    await until({
      what: 'the settled pull request to be recorded',
      check: async () => {
        const { task: current } = await titan.owner({
          args: [
            'task',
            'show',
            key,
            '--full',
          ],
        })

        return current.links.some((link: Link) => link.url === url && link.state === state)
      },
    })
    expect(checksItems().some(note => note.wake?.pullRequestUrl === url)).toBe(false)
    expect(checksItems().some(note => note.wake?.pullRequestUrl === openUrl)).toBe(true)
    await othrys.restart({
      restored: titan,
      whileStopped: () => {
        const path = join(
          titanFiles({
            home: process.env.OTHRYS_HOME!,
            titan: titan.id,
          }),
          'titan.log',
        )
        const last = JSON.parse(readFileSync(
          path,
          'utf8',
        ).trim()
          .split('\n')
          .at(-1)!)
        appendFileSync(
          path,
          `${JSON.stringify({
            n: last.n + 1,
            v: 1,
            at: last.at,
            by: 'daemon',
            t: 'legacy-fixture',
            id: 'legacy-settled-checks',
            change: [
              {
                path: [
                  'fields',
                  'contextNotes',
                ],
                value: legacyChecks.map(note => ({
                  ...note,
                  seq: { native: `${task.id}\0${note.source}` },
                })),
              },
            ],
          })}\n`,
        )
      },
    })
    const held = othrys.claude.plan({
      titan: titan.id,
      match: ({ text }) => text.includes(`checks: ${openUrl} green`),
      hold: true,
    })
    onTestFinished(() => held.release())
    const resuming = titan.owner({ args: ['resume'] })
    const heard = () => othrys.claude.sessions
      .filter(session => session.env.OTHRYS_TITAN === titan.id && !session.env.OTHRYS_TASK)
      .flatMap(session => session.received)
    await until({
      what: 'the unmerged green pull request to reach Titan automatically',
      check: () => heard().some(text => text.includes(`checks: ${openUrl} green`)),
    })
    await until({
      what: 'only the open pull request check in the held turn’s wake queue',
      check: () => {
        const queue = othrys.home().scopes[titan.id]?.queue

        return queue && [
          ...queue.waiting,
          ...queue.reading,
        ].filter(item => item.kind === 'checks').length === 1
      },
    })
    held.release()
    await resuming
    await titan.chat({ text: 'Read only the remaining open review result.' })
    expect(heard().some(text => text.includes(`checks: ${url} green`))).toBe(false)
  },
)

test.each([
  {
    number: 101,
    draft: true,
    checks: '1 passed, 0 failed, 1 total',
    recheck: true,
  },
  {
    number: 102,
    draft: false,
    checks: '1 passed, 0 failed, 2 total',
    recheck: true,
    checksPending: true,
  },
  {
    number: 103,
    draft: false,
    checks: '1 passed, 0 failed, 1 total',
    recheck: false,
  },
  {
    number: 106,
    draft: false,
    checks: '0 passed, 0 failed',
    recheck: true,
  },
  {
    number: 107,
    draft: false,
    checks: '2 passed, 0 failed, 2 total',
    failingNumber: 108,
    recheck: true,
  },
])(
  'a done line with PR $number is rechecked only when its delivery is unfinished',
  async ({
    number,
    draft,
    checks,
    recheck,
    checksPending,
    failingNumber,
  }) => {
    const {
      titan,
      main,
    } = await watchedTitan()
    const { key } = await stalledPullRequest({
      titan,
      number,
      draft,
      checks,
    })

    if (failingNumber !== undefined) {
      await stalledPullRequest({
        titan,
        existingTask: key,
        number: failingNumber,
        draft: false,
        checks: '0 passed, 1 failed, 1 total',
      })
    }

    await workerLine({
      titan,
      key,
      line: 'waiting: CI until 90',
    })
    await workerLine({
      titan,
      key,
      line: 'done: Side investigation finished',
    })
    await until({
      what: 'the done report to reach Titan',
      check: () => main.received.some(text => text.includes('done: Side investigation finished')),
    })
    stallClockOffsetMs += (checksPending ? 21 : 2) * MINUTE
    const task = await titan.task({ key })
    const alarm = `(othrys-task:${task.id}) no outcome:`

    if (checksPending) {
      await until({
        what: 'long-pending checks to reach Titan alongside the done recheck',
        check: () => main.received.some(text => text.includes(`(othrys-task:${task.id}) checks:`)),
      })
    }

    if (recheck) {
      await until({
        what: 'unfinished PR delivery to be rechecked despite the done line',
        check: () => main.received.some(text => text.includes(alarm)),
      })
    } else {
      await observeStallChecks({ titan })
      expect(main.received.some(text => text.includes(alarm))).toBe(false)
    }
  },
)

test(
  'pending checks and an expired wait join the next message of the owner a task waits for, while a failed check wakes Titan at once',
  async () => {
    const {
      titan,
      main,
    } = await watchedTitan()
    const {
      key,
      file,
    } = await stalledPullRequest({
      titan,
      number: 109,
      draft: false,
      checks: '0 passed, 0 failed, 1 total',
    })
    await workerLine({
      titan,
      key,
      line: 'waiting: A separate investigation until 10',
    })
    const { id } = await titan.task({ key })
    await titan.owner({
      args: [
        'send',
        '--task',
        id,
        '--to-owner',
        '--text',
        'Which example should the worker use?',
        '--actor',
        'titan',
      ],
    })
    const pending = () => loadTitan({ titanId: titan.id }).state.cards[id]!.needsYou
    expect(pending()?.text).toBe('Which example should the worker use?')

    stallClockOffsetMs += 21 * MINUTE
    await observeStallChecks({ titan })
    expect(main.received.some(text=>text.includes(`(othrys-task:${id}) checks:`))).toBe(false)
    expect(pending()?.text).toBe('Which example should the worker use?')
    await titan.chat({text:'Show my pending investigation.'})
    const ownerTurn=main.received.find(text=>text.includes('Show my pending investigation.'))!
    expect(ownerTurn).toContain('Which example should the worker use?')
    expect(ownerTurn).toContain('A separate investigation')

    const checks = '0 passed, 1 failed, 1 total'
    writeFileSync(
      file,
      JSON.stringify({
        state: 'open',
        draft: false,
        checks,
      }),
    )
    await refreshPullRequest({
      titan,
      key,
      checks,
    })
    await until({
      what: 'the failed check to wake Titan',
      check: () => main.received.some(text => text.includes('<othrys-wake>') && text.includes(`red (${checks})`)),
    })
    expect(pending()?.text).toBe('Which example should the worker use?')
  },
)

test(
  'unchanged pending PR checks wake Titan before the declared wait and survive restart, then stop when settled',
  async () => {
    const {
      titan,
      main,
    } = await watchedTitan()
    useFakeClock({
      now: '2026-01-05T10:00:00Z',
      dateOnly: true,
    })
    const {
      key,
      file,
    } = await stalledPullRequest({
      titan,
      number: 104,
      draft: true,
      checks: '0 passed, 0 failed, 1 total',
    })
    await workerLine({
      titan,
      key,
      line: 'waiting: CI approval until 90',
    })
    const task = await titan.task({ key })
    const alarm = `(othrys-task:${task.id}) checks:`
    const pendingSince = (await refreshPullRequest({
      titan,
      key,
      checks: '0 passed, 0 failed, 1 total',
    })).pendingChecksSince
    vi.setSystemTime(Date.now() + 19 * MINUTE)
    await observeStallChecks({ titan })
    expect(main.received.some(text => text.includes(alarm))).toBe(false)
    writeFileSync(
      file,
      JSON.stringify({
        state: 'open',
        draft: true,
        checks: '0 passed, 0 failed, 1 total',
        comments: 1,
      }),
    )
    const refreshed = await refreshPullRequest({
      titan,
      key,
      checks: '0 passed, 0 failed, 1 total',
      comments: 1,
    })
    expect(refreshed.pendingChecksSince).toBe(pendingSince)
    await until({
      what: 'the worker to finish reading the review comment',
      check: () => {
        const worker = othrys.claude.sessions.find(session => session.env.OTHRYS_TASK === task.id
          && session.received.some(text => text.includes('new review comment')))

        return worker && worker.answered === worker.received.length
      },
    })
    await workerLine({
      titan,
      key,
      line: 'waiting: CI approval until 90',
    })
    await othrys.restart({ restored: titan })
    const titanSessions = () => othrys.claude.sessions
      .filter(session => session.env.OTHRYS_TITAN === titan.id && session.env.OTHRYS_ACTOR === 'titan')
    const heard = () => titanSessions().flatMap(session => session.received)

    const wakeItems = ({ kind }: { kind: string }) => {
      const notes = loadTitan({ titanId: titan.id }).state.contextNotes ?? []

      return notes.filter(note => note.task === task.id && note.wake?.kind === kind)
    }

    const finishAlert = () => until({
      what: 'both pending-check deliveries to be durably recorded',
      check: () => wakeItems({ kind: 'checks' }).some(note => note.deliveries === 2),
    })
    vi.setSystemTime(Date.now() + 2 * MINUTE)
    await until({
      what: 'pending checks to wake Titan after 20 minutes across a restart',
      check: () => heard().some(text => text.includes(alarm) && text.includes('still pending')),
    })
    const alarms = () => heard().filter(text => text.includes(alarm) && text.includes('still pending')).length
    await until({
      what:'the pending-check episode to finish its one reminder',
      check:()=>alarms()===2,
    })
    await finishAlert()
    const count = alarms()

    const pendingItems = () => wakeItems({ kind: 'checks' })
    expect(wakeItems({ kind: 'stopped' })).toHaveLength(0)
    expect(pendingItems()).toHaveLength(1)
    const pendingId = pendingItems()[0]?.id
    expect(pendingId).toBeDefined()
    expect(pendingItems()[0]?.deliveries).toBe(2)
    await othrys.restart({ restored: titan })
    await observeStallChecks({ titan })
    expect(alarms()).toBe(count)
    vi.setSystemTime(Date.now() + 20 * MINUTE)
    await observeStallChecks({ titan })
    expect(alarms()).toBe(count)
    expect(pendingItems()).toHaveLength(1)
    expect(pendingItems()[0]).toMatchObject({
      id: pendingId,
      deliveries: 2,
    })
    const repeated = alarms()
    // An unprocessed alarm is listed again in every later message to Titan, whatever that one is about.
    await processAlarms({
      titan,
      task: task.id,
    })
    writeFileSync(
      file,
      JSON.stringify({
        state: 'open',
        draft: true,
        checks: '1 passed, 0 failed, 1 total',
      }),
    )
    const settled = await refreshPullRequest({
      titan,
      key,
      checks: '1 passed, 0 failed, 1 total',
    })
    expect(settled.pendingChecksSince).toBeUndefined()
    vi.setSystemTime(Date.now() + 21 * MINUTE)
    await observeStallChecks({ titan })
    expect(alarms()).toBe(repeated)

    writeFileSync(
      file,
      JSON.stringify({
        state: 'open',
        draft: true,
        checks: '0 passed, 0 failed, 1 total',
      }),
    )
    const pending = await refreshPullRequest({
      titan,
      key,
      checks: '0 passed, 0 failed, 1 total',
    })
    expect(pending.pendingChecksSince).toBe(new Date().toISOString())
    await observeStallChecks({ titan })
    expect(alarms()).toBe(repeated)

    vi.setSystemTime(Date.now() + 21 * MINUTE)
    await until({
      what: 'the new pending checks to wake Titan on their own deadline',
      check: () => alarms() === repeated + 1,
    })
    await until({
      what:'the new pending-check reminder to settle',
      check:()=>alarms()===repeated+2,
    })
    await finishAlert()
  },
)

test(
  'a current-head running workflow wakes Titan only after 45 minutes',
  async () => {
    const {
      titan,
      main,
    } = await watchedTitan()
    const number = 201
    const key = `run-${number}`
    const head = String(number).padEnd(
      40,
      'a',
    )
    const started = new Date().toISOString()
    const deadline = Date.parse(started) + 45 * MINUTE
    const workflowId = `${number}:1`
    writeFileSync(
      join(
        github,
        'o',
        'shop',
        `${number}.json`,
      ),
      JSON.stringify({
        state: 'open',
        draft: true,
        checks: '0 passed, 0 failed, 1 total',
        head,
        runs: [
          {
            id: number,
            check_suite_id: number,
            head_branch: 'feature',
            head_repository: { full_name: 'o/shop' },
            pull_requests: [{ number }],
            run_attempt: 1,
            head_sha: head,
            status: 'in_progress',
            created_at: started,
            run_started_at: started,
          },
        ],
      }),
    )
    await titan.startTask({ key })
    await titan.owner({
      args: [
        'link',
        key,
        '--url',
        `https://github.com/o/shop/pull/${number}`,
      ],
    })
    await workerLine({
      titan,
      key,
      line: 'waiting: CI until 180',
    })
    const task = await titan.task({ key })
    const alarm = `(othrys-task:${task.id}) checks:`
    await titan.owner({
      args: [
        'task',
        'refresh-links',
        key,
      ],
    })
    await until({
      what: 'the running current-head workflow to be saved with its start time',
      check: async () => {
        const { task } = await titan.owner({
          args: [
            'task',
            'show',
            key,
            '--full',
          ],
        })
        const link: Link | undefined = task.links[0]

        return link?.checksHead === head && link.pendingWorkflows?.some(run =>
          run.id === workflowId && run.status === 'in_progress' && run.since === started)
      },
    })
    await titan.chat({ text: 'Continue watching CI.' })
    await until({
      what: 'Titan to finish its turn',
      check: () => main.answered === main.received.length,
    })

    stallClockOffsetMs = deadline - MINUTE - Date.now()
    await observeStallChecks({ titan })
    expect(main.received.some(text => text.includes(alarm))).toBe(false)

    stallClockOffsetMs = deadline + MINUTE - Date.now()
    await until({
      what: 'the overdue running workflow to wake Titan',
      check: () => main.received.some(text => text.includes(alarm)
        && text.includes(`workflow ${workflowId} is in_progress`)),
    })
  },
)

const pendingRun = async ({
  titan,
  main,
  number,
  status,
}: {
  titan: Titan
  main: Awaited<ReturnType<typeof watchedTitan>>['main']
  number: number
  status: string
}) => {
  const key = `run-${number}`
  const prUrl = `https://github.com/o/shop/pull/${number}`
  const file = join(
    github,
    'o',
    'shop',
    `${number}.json`,
  )
  const head = String(number).padEnd(
    40,
    'a',
  )

  const writeRun = ({
    sha = head,
    since,
    state = status,
    attempt = 1,
  }: {
    sha?: string
    since?: number
    state?: string
    attempt?: number
  } = {}) => writeFileSync(
    file,
    JSON.stringify({
      state: 'open',
      draft: true,
      checks: state === 'completed' ? '1 passed, 0 failed, 1 total' : '0 passed, 0 failed, 1 total',
      head: sha,
      runs: [
        {
          id: number,
          check_suite_id: number,
          head_branch: 'feature',
          head_repository: { full_name: 'o/shop' },
          pull_requests: [{ number }],
          run_attempt: attempt,
          head_sha: sha,
          status: state,
          created_at: '',
          run_started_at: since === undefined ? null : new Date(since).toISOString(),
        },
        {
          id: number + 1000,
          check_suite_id: number + 1000,
          head_branch: 'other',
          head_repository: { full_name: 'o/shop' },
          pull_requests: [{ number: number + 1000 }],
          run_attempt: 1,
          head_sha: sha,
          status: 'queued',
          created_at: new Date(0).toISOString(),
          run_started_at: null,
        },
      ],
    }),
  )

  writeRun()
  const { worker } = await titan.startTask({ key })
  await titan.owner({
    args: [
      'link',
      key,
      '--url',
      prUrl,
    ],
  })

  const refresh = ({
    checks = '0 passed, 0 failed, 1 total',
    ...observed
  }: {
    checks?: string
    comments?: number
    head?: string
  } = {}) => refreshPullRequest({
    titan,
    key,
    checks,
    ...observed,
  })
  const link: Link = await refresh()
  expect(link.pendingWorkflows?.map(run => run.id)).toEqual([`${number}:1`])
  await workerLine({
    titan,
    key,
    line: 'waiting: CI until 180',
  })
  const task = await titan.task({ key })

  const finishTurn = async () => {
    await until({
      what: 'Titan to finish its pending-check turn',
      check: () => main.answered === main.received.length,
    })
    await processAlarms({
      titan,
      task: task.id,
    })
  }

  await titan.chat({ text: 'Continue watching CI.' })
  await finishTurn()

  return {
    key,
    prUrl,
    file,
    worker,
    writeRun,
    refresh,
    finishTurn,
    nextHead: String(number).padEnd(
      40,
      'b',
    ),
    alarms: () => mentions({
      received: main.received,
      text: `(othrys-task:${task.id}) checks:`,
    }),
    startOf: async ({
      attempt,
      status,
    }: {
      attempt: number
      status?: string
    }) => {
      const { task } = await titan.owner({
        args: [
          'task',
          'show',
          key,
          '--full',
        ],
      })

      return (task.links[0] as Link).pendingWorkflows
        ?.find(run => run.id === `${number}:${attempt}` && (!status || run.status === status))?.since
    },
  }
}

test(
  'a run that has not started is reported once for its pull request, after three hours, whatever is pushed or rerun later',
  async () => {
    const {
      titan,
      main,
    } = await watchedTitan()
    const {
      writeRun,
      refresh,
      finishTurn,
      nextHead,
      alarms,
      startOf,
    } = await pendingRun({
      titan,
      main,
      number: 202,
      status: 'queued',
    })
    stallClockOffsetMs = 179 * MINUTE
    await observeStallChecks({ titan })
    expect(alarms()).toBe(0)
    stallClockOffsetMs = 181 * MINUTE
    await until({
      what: 'a run queued for three hours to wake Titan',
      check: () => alarms() === 1,
    })
    await finishTurn()

    stallClockOffsetMs = 0
    writeRun({
      sha: nextHead,
      attempt: 2,
    })
    await refresh({ head: nextHead })
    const rerun = await until({
      what: 'the rerun of the pushed commit to be seen',
      check: () => startOf({ attempt: 2 }),
    })
    await refresh()
    expect(await startOf({ attempt: 2 })).toBe(rerun)

    const started = new Date(Date.parse(rerun) + 5 * MINUTE).toISOString()
    writeRun({
      sha: nextHead,
      since: Date.parse(started),
      attempt: 2,
    })
    await refresh()
    await until({
      what: 'the start time GitHub now gives the rerun',
      check: async () => await startOf({ attempt: 2 }) === started,
    })
    stallClockOffsetMs = 400 * MINUTE
    await observeStallChecks({ titan })
    expect(alarms()).toBe(1)
  },
)

test(
  'a run that waited for hours gets its 45 minutes from when it starts running, and none once it settles',
  async () => {
    const {
      titan,
      main,
    } = await watchedTitan()
    const {
      writeRun,
      refresh,
      finishTurn,
      alarms,
      startOf,
    } = await pendingRun({
      titan,
      main,
      number: 206,
      status: 'waiting',
    })
    const seen = await until({
      what: 'the waiting run to be seen',
      check: () => startOf({ attempt: 1 }),
    })
    const created = Date.parse(seen) - 170 * MINUTE
    writeRun({ since: created })
    await refresh()
    await until({
      what: 'the time the run was created',
      check: async () => await startOf({ attempt: 1 }) === new Date(created).toISOString(),
    })
    writeRun({
      since: created,
      state: 'in_progress',
    })
    await refresh()
    const running = await until({
      what: 'the approved run to be seen running',
      check: () => startOf({
        attempt: 1,
        status: 'in_progress',
      }),
    })
    expect(Date.parse(running)).toBeGreaterThan(created + 169 * MINUTE)
    await refresh()
    expect(await startOf({ attempt: 1 })).toBe(running)

    stallClockOffsetMs = 44 * MINUTE
    await observeStallChecks({ titan })
    expect(alarms()).toBe(0)
    stallClockOffsetMs = 46 * MINUTE
    await until({
      what: 'a run that hangs for 45 minutes to wake Titan',
      check: () => alarms() === 1,
    })
    await finishTurn()

    writeRun({
      since: created,
      state: 'completed',
    })
    await refresh({ checks: '1 passed, 0 failed, 1 total' })
    stallClockOffsetMs += 400 * MINUTE
    await observeStallChecks({ titan })
    expect(alarms()).toBe(1)
  },
)

test(
  'an approved run that moves to the queue raises no second alarm, and unreadable run times raise none while failed checks still reach the worker',
  async () => {
    const {
      titan,
      main,
    } = await watchedTitan()
    const {
      prUrl,
      file,
      worker,
      writeRun,
      refresh,
      finishTurn,
      nextHead,
      alarms,
      startOf,
    } = await pendingRun({
      titan,
      main,
      number: 203,
      status: 'waiting',
    })
    const seen = await until({
      what: 'the run that waits for approval to be seen',
      check: () => startOf({ attempt: 1 }),
    })
    const started = Date.parse(seen) - 10 * MINUTE
    writeRun({ since: started })
    await refresh()
    await until({
      what: 'the start time GitHub now gives the run',
      check: async () => await startOf({ attempt: 1 }) === new Date(started).toISOString(),
    })
    stallClockOffsetMs = 171 * MINUTE
    await until({
      what: 'the overdue run that waits for approval to wake Titan',
      check: () => alarms() === 1,
    })
    await finishTurn()
    writeRun({
      since: started + MINUTE / 2,
      state: 'queued',
    })
    await refresh()
    await until({
      what: 'the overdue run to move from approval to the queue',
      check: () => startOf({
        attempt: 1,
        status: 'queued',
      }),
    })
    await observeStallChecks({ titan })
    expect(alarms()).toBe(1)

    stallClockOffsetMs = 0
    writeFileSync(
      file,
      JSON.stringify({
        state: 'open',
        draft: true,
        head: nextHead,
        checks: '0 passed, 1 failed, 2 total',
        comments: 1,
        actionsError: true,
      }),
    )
    const updated = await refresh({
      checks: '0 passed, 1 failed, 2 total',
      comments: 1,
      head: nextHead,
    })
    expect(updated.workflowTimingUnavailable).toBe(true)
    await until({
      what: 'failed checks and new comments to reach the worker despite the Actions API failure',
      check: () => {
        const failed = worker.received.some(text => text.includes(`Checks failed on ${prUrl}`))
        const commented = worker.received.some(text => text.includes('1 new review comment'))

        return failed && commented
      },
    })
    stallClockOffsetMs = 181 * MINUTE
    await observeStallChecks({ titan })
    expect(alarms()).toBe(1)
  },
)

test(
  'approval waits use the PR-associated attempt clock before a pending job exists',
  async () => {
    const {
      titan,
      main,
    } = await watchedTitan()
    const number = 205
    const {
      key,
      file,
    } = await stalledPullRequest({
      titan,
      number,
      draft: true,
      checks: '0 passed, 0 failed, 1 total',
    })
    const initial = await refreshPullRequest({
      titan,
      key,
      checks: '0 passed, 0 failed, 1 total',
    })
    const head = initial.checksHead
    const started = new Date(Date.parse(initial.pendingChecksSince) + 15 * MINUTE).toISOString()
    await workerLine({
      titan,
      key,
      line: 'waiting: CI until 180',
    })
    const task = await titan.task({ key })
    const alarm = `(othrys-task:${task.id}) checks:`

    writeFileSync(
      file,
      JSON.stringify({
        state: 'open',
        draft: true,
        checks: '0 passed, 0 failed, 1 total',
        head,
        timingChecks: [],
        timingChecksError: true,
        runs: [
          {
            id: number,
            check_suite_id: number,
            head_branch: 'feature',
            head_repository: { full_name: 'o/shop' },
            pull_requests: [{ number }],
            run_attempt: 1,
            head_sha: head,
            status: 'waiting',
            created_at: started,
            run_started_at: started,
          },
        ],
      }),
    )
    await refreshPullRequest({
      titan,
      key,
      checks: '0 passed, 0 failed, 1 total',
    })
    await until({
      what: 'the approval attempt to be saved with its start time',
      check: async () => {
        const { task } = await titan.owner({
          args: [
            'task',
            'show',
            key,
            '--full',
          ],
        })
        const link: Link | undefined = task.links[0]

        return link?.pendingChecksSince === initial.pendingChecksSince
          && link?.pendingWorkflows?.some(run => run.id === `${number}:1` && run.since === started)
      },
    })
    await titan.chat({ text: 'Continue watching CI.' })
    await until({
      what: 'Titan to finish its turn',
      check: () => main.answered === main.received.length,
    })

    stallClockOffsetMs = 185 * MINUTE
    await observeStallChecks({ titan })
    expect(main.received.some(text => text.includes(alarm))).toBe(false)

    stallClockOffsetMs = 196 * MINUTE
    await until({
      what: 'the overdue approval attempt to wake Titan',
      check: () => main.received.some(text => text.includes(alarm)
        && text.includes(`workflow ${number}:1 is waiting`)),
    })
  },
)

test(
  'moving PR heads preserve saved checks and resume verification when stable',
  async () => {
    const { titan } = await watchedTitan()
    const key = 'moving-heads'
    const { worker } = await titan.startTask({ key })
    const { file } = await stalledPullRequest({
      titan,
      existingTask: key,
      number: 204,
      draft: false,
      checks: '1 passed, 0 failed, 1 total',
    })
    const saved = await refreshPullRequest({
      titan,
      key,
      checks: '1 passed, 0 failed, 1 total',
    })
    expect(saved.checksHead).toBeDefined()

    const nextHead = 'd'.repeat(40)
    writeFileSync(
      file,
      JSON.stringify({
        state: 'open',
        head: 'c'.repeat(40),
        checks: '0 passed, 1 failed, 1 total',
        title: 'Updated while pushing',
        comments: 1,
        pushAfterView: {
          head: nextHead,
          repeat: true,
        },
      }),
    )
    const moving = await refreshPullRequest({
      titan,
      key,
      checks: '1 passed, 0 failed, 1 total',
      comments: 1,
      head: saved.checksHead,
    })
    expect(moving.title).toBe('Updated while pushing')
    expect(moving.checksVerificationUnavailable).toBe(true)
    expect(readyForReview({ link: moving })).toBe(false)
    await until({
      what: 'comment updates to reach the worker while head verification is unavailable',
      check: () => worker.received.some(text => text.includes('1 new review comment')),
    })
    expect(worker.received.some(text => text.includes('Checks failed on'))).toBe(false)

    writeFileSync(
      file,
      JSON.stringify({
        state: 'open',
        head: nextHead,
        checks: '2 passed, 0 failed, 2 total',
        comments: 1,
      }),
    )
    const recovered = await refreshPullRequest({
      titan,
      key,
      checks: '2 passed, 0 failed, 2 total',
      head: nextHead,
    })
    expect(recovered.checksVerificationUnavailable).toBeUndefined()
    expect(readyForReview({ link: recovered })).toBe(true)
  },
)

test(
  'a run that finishes between the checks read and the runs read leaves no pending checks without a workflow',
  async () => {
    const head = '9'.repeat(40)
    writeFileSync(
      join(
        github,
        'o',
        'shop',
        '305.json',
      ),
      JSON.stringify({
        state: 'open',
        head,
        checks: '1 passed, 0 failed, 2 total',
        runs: [
          {
            id: 305,
            check_suite_id: 305,
            head_branch: 'feature',
            head_repository: { full_name: 'o/shop' },
            pull_requests: [{ number: 305 }],
            run_attempt: 1,
            head_sha: head,
            status: 'completed',
            created_at: '2026-01-05T10:00:00Z',
            run_started_at: '2026-01-05T10:00:00Z',
          },
        ],
        afterRuns: { checks: '2 passed, 0 failed, 2 total' },
      }),
    )
    const status = await pullRequestStatus({ url: 'https://github.com/o/shop/pull/305' })
    expect(status?.checks).toMatchObject({
      summary: '2 passed, 0 failed, 2 total',
      pending: 0,
    })
    expect(status?.pendingWorkflows).toBeUndefined()
  },
)

test(
  'a head change does not prevent a reread when the workflow finishes',
  async () => {
    const head = '8'.repeat(40)
    writeFileSync(
      join(
        github,
        'o',
        'shop',
        '306.json',
      ),
      JSON.stringify({
        state: 'open',
        head: '7'.repeat(40),
        checks: '1 passed, 0 failed, 2 total',
        pushAfterView: { head },
        afterRuns: { checks: '2 passed, 0 failed, 2 total' },
      }),
    )
    const status = await pullRequestStatus({ url: 'https://github.com/o/shop/pull/306' })
    expect(status?.checks.pending).toBe(0)
    expect(status?.pendingWorkflows).toBeUndefined()
  },
)

test(
  'pending checks without a workflow remain pending after a reread',
  async () => {
    writeFileSync(
      join(
        github,
        'o',
        'shop',
        '307.json',
      ),
      JSON.stringify({
        state: 'open',
        head: '6'.repeat(40),
        checks: '1 passed, 0 failed, 2 total',
      }),
    )
    const status = await pullRequestStatus({ url: 'https://github.com/o/shop/pull/307' })
    expect(status?.checks.pending).toBe(1)
    expect(status?.pendingWorkflows).toEqual([])
  },
)

test(
  'Titan hears once of a pull request that GitHub ran no checks on, when its card never had a worker',
  async () => {
    const {
      titan,
      main,
    } = await watchedTitan()
    writeFileSync(
      join(
        github,
        'o',
        'shop',
        '971.json',
      ),
      JSON.stringify({
        state: 'open',
        title: 'No checks here',
      }),
    )
    const { card } = await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--title',
        'Only waits to be merged',
      ],
    })
    const url = 'https://github.com/o/shop/pull/971'
    await titan.owner({
      args: [
        'link',
        card.id,
        '--url',
        url,
      ],
    })
    await titan.owner({
      args: [
        'task',
        'refresh-links',
        card.id,
      ],
    })
    const heard = () => mentions({
      received: main.received,
      text: `${url} is open and GitHub ran no checks on it`,
    })
    await observeStallChecks({ titan })
    expect(heard()).toBe(0)

    stallClockOffsetMs = 11 * MINUTE
    await until({
      what: 'Titan to hear of the pull request without checks',
      check: () => heard() > 0,
    })
    await processAlarms({
      titan,
      task: card.id,
    })
    const told = heard()
    await observeStallChecks({ titan })
    await titan.chat({ text: 'Is there anything else?' })
    expect(heard()).toBe(told)
  },
)

test.each([
  { helper: 'off' },
  { helper: 'auto' },
])(
  'a retained worker question holds ordinary rechecks with helper $helper but keeps explicit deadlines',
  async ({ helper }) => {
    const {
      titan,
      main,
    } = await watchedTitan()
    await titan.owner({
      args: [
        'titan',
        'set',
        '--helper',
        helper,
      ],
    })
    const { worker } = await titan.startTask({ key: 'retained-owner-question' })
    const task = await titan.task({ key: 'retained-owner-question' })
    await until({
      what: 'the worker to finish',
      check: () => worker.answered === 1,
    })
    othrys.claude.plan({
      titan: titan.id,
      match: ({ text }) => text.includes('Granted tasks:'),
      reply: JSON.stringify({
        outcomes: [
          {
            task: task.id,
            audience: 'routine',
            silent: true,
            summary: 'The synthetic wait was checked.',
          },
        ],
      }),
    })
    const heard = () => othrys.claude.sessions
      .filter(session => session.env.OTHRYS_TITAN === titan.id && !session.env.OTHRYS_TASK)
      .flatMap(session => session.received)
    await workerLine({
      titan,
      key: task.id,
      line: 'needs-you: Which synthetic sample should I use?',
    })
    await workerLine({
      titan,
      key: task.id,
      line: 'waiting: The sample choice',
    })
    await until({
      what: 'Titan to have heard that the card needs the owner',
      check: () => heard().some(text => text.includes('needs-you: Which synthetic sample should I use?'))
        && main.answered === main.received.length,
    })
    const before = heard().length
    stallClockOffsetMs = FOUR_HOURS + MINUTE
    await observeStallChecks({ titan })
    expect(heard()).toHaveLength(before)
    expect(openQuestion({
      titan,
      task: task.id,
    })).toBe('Which synthetic sample should I use?')
    await titan.chat({ text: 'Show the question that is waiting for me.' })
    expect(main.received.at(-1)).toContain('Which synthetic sample should I use?')

    await workerLine({
      titan,
      key: task.id,
      line: 'waiting: The scheduled sample check until 0',
    })
    await until({
      what: 'the explicit deadline to wake Titan or its helper despite the retained question',
      check: () => heard().some(text => text.includes('wait recheck:') && text.includes('The scheduled sample check')),
    })
    expect(openQuestion({
      titan,
      task: task.id,
    })).toBe('Which synthetic sample should I use?')
    const answeredTurns = worker.received.length
    await titan.owner({
      args: [
        'send',
        '--task',
        task.id,
        '--text',
        'Use the first synthetic sample.',
      ],
    })
    await until({
      what: 'the answered worker to finish its next turn',
      check: () => worker.received.length > answeredTurns
        && worker.answered === worker.received.length,
    })
    expect(openQuestion({
      titan,
      task: task.id,
    })).toBeFalsy()
    await workerLine({
      titan,
      key: task.id,
      line: 'waiting: The next ordinary check',
    })
    stallClockOffsetMs += FOUR_HOURS + MINUTE
    await until({
      what: 'ordinary rechecks to work again after the answer',
      check: () => heard().some(text => text.includes('wait recheck:') && text.includes('The next ordinary check')),
    })
  },
)

test(
  'a failed Codex turn gives Titan the provider reason in its stopped wake',
  async () => {
    const {
      titan,
      main,
    } = await watchedTitan()
    await createTask({
      titan,
      key: 'model-refused',
    })
    const { id } = await titan.task({ key: 'model-refused' })
    const reason = 'The gpt-6.1-sol model is not supported when using Codex with a ChatGPT account.'
    othrys.codex.plan({
      titan: titan.id,
      match: ({ text }) => text.includes('Brief for model-refused'),
      codexTurnError: reason,
      codexErrorInfo: 'model_not_found',
    })
    await titan.owner({
      args: [
        'task',
        'start',
        id,
        '--harness',
        'codex',
      ],
    })
    await until({
      what: 'Codex to finish the failed turn',
      check: () => loadTitan({ titanId: titan.id }).state.cards[id]?.stopCause === 'failed',
    })
    stallClockOffsetMs = MINUTE
    await until({
      what: 'Titan to receive the stopped wake with the provider reason',
      check: () => main.received.some(text => text.includes(`(othrys-task:${id}) stopped:`) && text.includes(reason)),
    })
  },
)
