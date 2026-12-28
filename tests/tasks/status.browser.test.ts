// Runs for: apps/server/accounts, apps/server/agents, apps/server/chat, apps/server/messages, apps/server/tasks, apps/server/workers, apps/web/src/accounts, apps/web/src/agents, apps/web/src/chat, apps/web/src/oracle, apps/web/src/tasks
// Holds: Independent first-send flows for Titan and a task without an attached worker show Starting… on the first animation frame after Send, Thinking at turn start, Working through tools, and no chat status once the turn ends while the pill says Idle. The worker pill and chat agree on each sampled frame. A refused first start and outside delivery keep their reason on the message and leave the real task state in its pill; outside Titan refusals survive Retry and reload without inferred receipts; later in-place turns follow live lifecycle facts. Refused turns show their reason once, later turns clear stale failures, and Oracle preserves status on tasks with a retention deadline.
import { observedStatus } from '#web-tasks/observed-status.ts'
import { readEvents } from '#store/event-log.ts'
import type { Card } from '#tasks/model.ts'
import type { Locator, Page } from 'playwright-core'
import { beforeAll, expect, test } from 'vitest'
import { openTitan } from '../setup/browser/page.ts'
import { workerLine } from '../setup/worker-log.ts'
import { startOthrys, until, type Othrys } from '../setup/othrys.ts'

let othrys: Othrys
const EXITED_PROCESS_PID = '2147483647'
beforeAll(async () => {
  othrys = await startOthrys()
})

function holdableSends() {
  const held: (() => void)[] = []
  let holding = false

  return {
    arrived: () => until({
      what: 'the held send',
      check: () => held.length > 0,
    }),
    hold: () => {
      holding = true
    },
    release: () => {
      holding = false

      for (const send of held.splice(0)) {
        send()
      }
    },
    beforeLoad: async ({ page }: { page: Page }) => {
      await page.routeWebSocket(
        /\/ws(\?|$)/,
        socket => {
          const server = socket.connectToServer()
          socket.onMessage(message => {
            const command = JSON.parse(String(message)) as {
              type?: string
              name?: string
              args?: string[]
            }

            if (holding && command.type === 'command' && command.args?.[0] === 'send'
              && (command.name === 'titan' || command.name === 'task')) {
              held.push(() => server.send(message))
            } else {
              server.send(message)
            }
          })
        },
      )
    },
  }
}

const titanChatOf = ({
  page,
  titanId,
}: {
  page: Page
  titanId: string
}) => page.locator(`[data-titan="${titanId}"] .titan-chat`)

async function openChat({
  titanId,
  taskId,
  beforeLoad,
}: {
  titanId: string
  taskId: string
  beforeLoad?({ page }: { page: Page }): Promise<void>
}) {
  const page = await openTitan({
    port: othrys.port(),
    titanId,
    beforeLoad,
  })
  const card = page.locator(`[data-titan="${titanId}"] [data-task="${taskId}"]`)
  await card.locator('.card-open').click()
  await card.getByRole(
    'textbox',
    { name: 'Message worker' },
  ).waitFor()

  return {
    page,
    card,
  }
}

const colorOf = ({
  shown,
  tone,
}: {
  shown: Locator
  tone: string
}) => shown.evaluate(
  (
    element,
    tone,
  ) => {
    const probe = document.createElement('i')
    probe.className = `text-${tone}`
    document.body.append(probe)
    const expected = getComputedStyle(probe).color
    probe.remove()

    return {
      expected,
      actual: getComputedStyle(element).color,
    }
  },
  tone,
)

const workerStatus = ({ card }: { card: Locator }) => card.getByLabel(
  'Worker status',
  { exact: true },
)

async function showsStatus({
  card,
  label,
}: {
  card: Locator
  label: string
}) {
  await card.locator(`.agent-activity[aria-label="${label}"]`).waitFor()

  if (label === 'Idle') {
    await workerStatus({ card }).waitFor({ state: 'detached' })
  } else {
    await expect.poll(() => workerStatus({ card }).textContent()).toBe(label)
    const pill = card.locator('.agent-activity')
    const tone = label === 'Thinking' || label === 'Working' ? 'blue' : 'red'
    const pillColor = await colorOf({
      shown: pill,
      tone,
    })
    expect(pillColor.actual).toBe(pillColor.expected)
    const workerColor = await colorOf({
      shown: workerStatus({ card }),
      tone,
    })
    expect(workerColor.actual).toBe(workerColor.expected)
  }
}

async function sendMessage({
  chat,
  field,
  button,
  text,
}: {
  chat: Locator
  field: string
  button: string
  text: string
}) {
  await chat.getByRole(
    'textbox',
    { name: field },
  ).fill(text)
  await chat.getByRole(
    'button',
    { name: button },
  ).click()
}

const sendToWorker = ({
  card,
  text,
}: {
  card: Locator
  text: string
}) => sendMessage({
  chat: card,
  field: 'Message worker',
  button: 'Send to worker',
  text,
})

const sendToTitan = ({
  chat,
  text,
}: {
  chat: Locator
  text: string
}) => sendMessage({
  chat,
  field: 'Reply to Titan',
  button: 'Send reply',
  text,
})

type BadgeFrame = Record<string, string | undefined>
type BadgeWindow = Window & {
  badgeFrames: BadgeFrame[]
  badgeFrameRequest?: number
}

const recordBadges = ({
  page,
  badges,
}: {
  page: Page
  badges: Record<string, string>
}) => page.evaluate(
  selectors => {
    const badgeWindow = window as unknown as BadgeWindow

    if (badgeWindow.badgeFrameRequest !== undefined) {
      cancelAnimationFrame(badgeWindow.badgeFrameRequest)
    }

    const frames: BadgeFrame[] = []
    Object.assign(
      window,
      { badgeFrames: frames },
    )

    const sample = () => {
      frames.push(Object.fromEntries(Object.entries(selectors).map(([
        name,
        selector,
      ]) => [
        name,
        document.querySelector(selector)?.textContent ?? undefined,
      ])))
      badgeWindow.badgeFrameRequest = requestAnimationFrame(sample)
    }

    document.addEventListener(
      'click',
      () => {
        badgeWindow.badgeFrameRequest = requestAnimationFrame(sample)
      },
      {
        capture: true,
        once: true,
      },
    )
  },
  badges,
)

const badgeFrames = async ({ page }: { page: Page }) => {
  await expect.poll(() => page.evaluate(
    () => (window as unknown as BadgeWindow).badgeFrames.length,
  ))
    .toBeGreaterThan(0)

  return page.evaluate(() => (window as unknown as BadgeWindow).badgeFrames)
}

const cardBadges = ({ taskId }: { taskId: string }) => ({
  pill: `[data-task="${taskId}"] .activity-text`,
  task: `[data-task="${taskId}"] [aria-label="Worker status"]`,
})

const turns = [
  {
    text: 'Check live badges before tools',
    label: 'Thinking',
    tool: undefined,
  },
  {
    text: 'Check live badges with tools',
    label: 'Working',
    tool: {
      id: 'live_badge_tool',
      name: 'Bash',
      input: { command: 'pwd' },
    },
  },
]

test.each([
  { sessionActivity: 'ended' },
  { sessionActivity: 'interrupted' },
] as const)(
  'a send to a session that is $sessionActivity shows Starting…',
  ({ sessionActivity }) => {
    expect(observedStatus({
      card: {
        id: 'task-1',
        title: 'Ended session',
        attention: [] as Card['attention'],
        agent: {
          provider: 'claude-code',
          sessionId: 'session-1',
        },
        sessionActivity,
      } as Card,
      pending: {},
    }).text).toBe('starting…')
  },
)

test(
  'hook activity updates the card and chat and saves only its turn changes',
  async () => {
    const titan = await othrys.titan()
    await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--key',
        'event-diet',
        '--title',
        'Quiet event history',
      ],
    })
    const observe = async ({ activity }: { activity: string }) => titan.owner({
      args: [
        'push',
        '--key',
        'event-diet',
        '--file',
        '-',
      ],
      input: JSON.stringify({
        activity,
        agent: {
          provider: 'claude-code',
          sessionId: 'event-diet',
        },
        source: {
          adapter: 'hooks',
          instanceId: 'claude',
          objectId: 'event-diet',
          observedAt: new Date().toISOString(),
        },
      }),
    })
    await observe({ activity: 'finished' })
    const task = await titan.task({ key: 'event-diet' })
    const { card } = await openChat({
      titanId: titan.id,
      taskId: task.id,
    })
    await showsStatus({
      card,
      label: 'Idle',
    })
    await observe({ activity: 'working' })
    await showsStatus({
      card,
      label: 'Thinking',
    })
    await observe({ activity: 'finished' })
    await showsStatus({
      card,
      label: 'Idle',
    })
    await observe({ activity: 'finished' })
    const saved = readEvents({
      titanId: titan.id,
      types: [
        'session.observed',
        'card.observed',
      ],
    }).map(event => {
      const fields = event.type === 'session.observed' && 'fields' in event.data ? event.data.fields : undefined

      return {
        type: event.type,
        activity: fields?.activity,
      }
    })
    expect(saved).toEqual([
      {
        type: 'session.observed',
        activity: 'finished',
      },
      {
        type: 'session.observed',
        activity: 'working',
      },
      {
        type: 'session.observed',
        activity: 'finished',
      },
    ])
    expect(readEvents({
      titanId: titan.id,
      types: ['task.created'],
    }).map(event => ({ type: event.type }))).toEqual([{ type: 'task.created' }])
  },
)

test(
  'Titan sends show Starting… for a new session and Waiting for Claude… for an open session',
  async () => {
    const titan = await othrys.titan()
    const sends = holdableSends()
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      beforeLoad: sends.beforeLoad,
    })
    const chat = titanChatOf({
      page,
      titanId: titan.id,
    })
    const badge = chat.getByLabel(
      'Titan status',
      { exact: true },
    )

    for (const [
      index,
      {
        text,
        label,
        tool,
      },
    ] of turns.entries()) {
      const pendingLabel = index === 0 ? 'Starting…' : 'Waiting for Claude…'
      const turn = othrys.claude.plan({
        titan: titan.id,
        text,
        tool,
        hold: true,
      })
      sends.hold()
      await recordBadges({
        page,
        badges: { titan: `[data-titan="${titan.id}"] .titan-chat [aria-label="Titan status"]` },
      })
      await sendToTitan({
        chat,
        text,
      })
      await sends.arrived()
      expect((await badgeFrames({ page }))[0]).toEqual({ titan: pendingLabel })

      try {
        sends.release()
        await expect.poll(() => badge.textContent()).toBe(label)
        const titanColor = await colorOf({
          shown: badge,
          tone: 'blue',
        })
        expect(titanColor.actual).toBe(titanColor.expected)
        await expect.poll(async () => (await badgeFrames({ page })).some(
          frame => frame.titan === label,
        ))
          .toBe(true)
        const frames = await badgeFrames({ page })
        expect(frames.filter(frame => ![
          pendingLabel,
          'Thinking',
          'Working',
        ].includes(frame.titan ?? ''))).toEqual([])
      } finally {
        turn.release()
      }

      await badge.waitFor({ state: 'detached' })
    }
  },
)

test(
  'a running worker moved to another Titan keeps its live badge and receives the destination composer message once',
  async () => {
    const source = await othrys.titan()
    const target = await othrys.titan()
    const { worker } = await source.startTask({ key: 'moving-live-worker' })
    const task = await source.task({ key: 'moving-live-worker' })
    const held = othrys.claude.plan({
      titan: source.id,
      match: ({ text }) => text.includes('Keep working during the move'),
      hold: true,
      folds: true,
      tool: {
        id: 'moving-worker-tool',
        name: 'Bash',
        input: { command: 'echo moving' },
      },
    })

    try {
      await source.owner({
        args: [
          'reply',
          task.id,
          '--text',
          'Keep working during the move',
        ],
      })
      const original = await openChat({
        titanId: source.id,
        taskId: task.id,
      })
      await showsStatus({
        card: original.card,
        label: 'Working',
      })
      await source.owner({
        args: [
          'task',
          'move',
          task.id,
          '--to-titan',
          target.id,
        ],
      })
      await source.owner({
        args: [
          'titan',
          'remove',
          source.id,
        ],
      })
      const { card } = await openChat({
        titanId: target.id,
        taskId: task.id,
      })
      await showsStatus({
        card,
        label: 'Working',
      })
      const text = 'Continue in the destination Titan'
      await sendToWorker({
        card,
        text,
      })
      await until({
        what: 'the original worker receives the destination composer message',
        check: () => worker.received.some(message => message.includes(text)),
      })
      expect(worker.received.filter(message => message.includes(text))).toHaveLength(1)
      expect(worker.closed).toBe(false)
      held.release()
      await showsStatus({
        card,
        label: 'Idle',
      })
      expect(worker.received.filter(message => message.includes(text))).toHaveLength(1)
      expect((await target.owner({
        args: [
          'task',
          'show',
          task.id,
          '--full',
        ],
      })).task.agent.sessionId).toBe(worker.id)
    } finally {
      held.release()
    }
  },
)

test(
  'worker first send shows Starting… before attachment and reports a refused start',
  async () => {
    const titan = await othrys.titan()
    const folder = titan.folder({ name: 'live-badges' })
    await titan.owner({
      args: [
        'project',
        'add',
        folder,
      ],
    })
    await titan.owner({
      args: [
        'project',
        'set',
        folder,
        '--copy',
        'echo no copy >&2; exit 1',
      ],
    })
    await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--key',
        'live-badges',
        '--title',
        'Task live-badges',
        '--project',
        folder,
        '--folder',
        folder,
      ],
    })
    const task = await titan.task({ key: 'live-badges' })
    const sends = holdableSends()
    const {
      page,
      card,
    } = await openChat({
      titanId: titan.id,
      taskId: task.id,
      beforeLoad: sends.beforeLoad,
    })
    sends.hold()
    await recordBadges({
      page,
      badges: cardBadges({ taskId: task.id }),
    })
    await sendToWorker({
      card,
      text: 'Start the never-attached worker',
    })
    await sends.arrived()
    expect((await badgeFrames({ page }))[0]).toEqual({
      pill: 'Starting…',
      task: 'Starting…',
    })
    expect((await titan.task({ key: 'live-badges' })).agent).toBeUndefined()
    sends.release()
    await card.getByRole('alert').filter({ hasText: 'The copy command of live-badges failed: no copy' })
      .waitFor()
    await expect.poll(() => page.getByText(
      'The copy command of live-badges failed: no copy',
      { exact: false },
    ).count()).toBe(1)
    await card.locator('.agent-activity[aria-label="Not started"]').waitFor()
    await workerStatus({ card }).waitFor({ state: 'detached' })
    expect((await titan.task({ key: 'live-badges' })).agent).toBeUndefined()
  },
)

test(
  'an idle Claude worker shows Waiting for Claude… on the card and chat before its next turn',
  async () => {
    const titan = await othrys.titan()
    const key = 'live-badges'
    await titan.startTask({
      key,
      harness: 'claude',
    })
    await until({
      what: 'the initial worker turn to end',
      check: async () => (await titan.task({ key })).status === 'idle',
    })
    const task = await titan.task({ key })
    const sends = holdableSends()
    const {
      page,
      card,
    } = await openChat({
      titanId: titan.id,
      taskId: task.id,
      beforeLoad: sends.beforeLoad,
    })
    await showsStatus({
      card,
      label: 'Idle',
    })

    for (const {
      text,
      label,
      tool,
    } of turns) {
      const turn = othrys.claude.plan({
        titan: titan.id,
        match: ({ text: prompt }) => prompt.includes(text),
        tool,
        hold: true,
      })

      sends.hold()
      await recordBadges({
        page,
        badges: cardBadges({ taskId: task.id }),
      })
      await sendToWorker({
        card,
        text,
      })
      await sends.arrived()
      expect((await badgeFrames({ page }))[0]).toEqual({
        pill: 'Waiting for Claude…',
        task: 'Waiting for Claude…',
      })

      try {
        sends.release()
        await showsStatus({
          card,
          label,
        })
        await expect.poll(async () => (await badgeFrames({ page })).some(
          frame => frame.pill === label && frame.task === label,
        )).toBe(true)
        const frames = await badgeFrames({ page })
        const active = [
          'Waiting for Claude…',
          'Thinking',
          'Working',
        ]
        expect(frames.filter(frame => !active.includes(frame.pill ?? '') || !active.includes(frame.task ?? ''))).toEqual([])
        expect(frames.filter(frame => frame.pill !== frame.task)).toEqual([])
        expect((await titan.task({ key: 'live-badges' })).status).toBe('running')
      } finally {
        turn.release()
      }

      await showsStatus({
        card,
        label: 'Idle',
      })
      expect((await titan.task({ key: 'live-badges' })).status).toBe('idle')
    }
  },
)

test(
  'a refused turn keeps its reason on the message and leaves the Titan and worker state accurate',
  async () => {
    const titan = await othrys.titan()
    const owner = await titan.page()
    await owner.send({
      name: 'titan-agent',
      args: [JSON.stringify({ harness: 'codex' })],
    })
    owner.close()
    await titan.startTask({
      key: 'refused-badges',
      harness: 'codex',
    })
    await until({
      what: 'the initial worker turn to end',
      check: async () => (await titan.task({ key: 'refused-badges' })).status === 'idle',
    })
    const task = await titan.task({ key: 'refused-badges' })
    const sends = holdableSends()
    const {
      page,
      card,
    } = await openChat({
      titanId: titan.id,
      taskId: task.id,
      beforeLoad: sends.beforeLoad,
    })
    const chat = titanChatOf({
      page,
      titanId: titan.id,
    })
    const titanStatus = chat.getByLabel(
      'Titan status',
      { exact: true },
    )
    othrys.codex.plan({
      titan: titan.id,
      text: 'Refuse Titan badge turn',
      refuse: true,
    })
    othrys.codex.plan({
      titan: titan.id,
      match: ({ text }) => text.includes('Refuse worker badge turn'),
      refuse: true,
    })
    await sendToTitan({
      chat,
      text: 'Refuse Titan badge turn',
    })
    const refusal = /refused this turn/
    await chat.getByRole('alert').filter({ hasText: refusal })
      .waitFor()
    await expect.poll(() => page.getByText(refusal).count()).toBe(1)
    sends.hold()
    await recordBadges({
      page,
      badges: cardBadges({ taskId: task.id }),
    })
    await sendToWorker({
      card,
      text: 'Refuse worker badge turn',
    })
    await sends.arrived()
    expect((await badgeFrames({ page }))[0]).toEqual({
      pill: 'Waiting for Codex…',
      task: 'Waiting for Codex…',
    })
    sends.release()
    await card.getByRole('alert').filter({ hasText: refusal })
      .waitFor()
    await expect.poll(() => page.getByText(refusal).count()).toBe(2)
    await card.locator('.agent-activity[aria-label="Stopped"]').waitFor()
    await workerStatus({ card }).waitFor({ state: 'detached' })
    expect(await page.locator('.chat-running-status .working-dots').count()).toBe(0)

    const resumed = othrys.codex.plan({
      titan: titan.id,
      match: ({ text }) => text.includes('Resume worker from CLI'),
      hold: true,
    })

    try {
      await titan.owner({
        args: [
          'reply',
          'refused-badges',
          '--text',
          'Resume worker from CLI',
        ],
      })
      await showsStatus({
        card,
        label: 'Thinking',
      })
    } finally {
      resumed.release()
    }

    await showsStatus({
      card,
      label: 'Idle',
    })
    const recovery = othrys.codex.plan({
      titan: titan.id,
      text: 'Recover Titan badge turn',
      hold: true,
    })

    try {
      await sendToTitan({
        chat,
        text: 'Recover Titan badge turn',
      })
      await expect.poll(() => titanStatus.textContent()).toBe('Thinking')
    } finally {
      recovery.release()
    }

    await titanStatus.waitFor({ state: 'detached' })
  },
)

test.each([
  { target: 'worker' },
  { target: 'Titan' },
])(
  'an outside $target keeps its refusal on the message and preserves its native state',
  async ({ target }) => {
    const titan = await othrys.titan()
    await titan.owner({
      args: [
        'push',
        '--key',
        'outside-session',
        '--file',
        '-',
      ],
      input: JSON.stringify({
        title: 'Exited outside session',
        activity: 'finished',
        agent: {
          provider: 'claude-code',
          sessionId: 'exited-outside-session',
        },
        // The impossible PID fails the identity check before any terminal adapter runs.
        terminal: {
          tty: '/dev/ttys9999',
          pid: EXITED_PROCESS_PID,
          program: 'Apple_Terminal',
        },
      }),
    })

    if (target === 'worker') {
      await titan.owner({
        args: [
          'task',
          'create',
          '--no-start',
          '--key',
          'outside-refusal',
          '--title',
          'Exited outside session',
        ],
      })
      await titan.owner({
        args: [
          'task',
          'attach',
          'outside-refusal',
          '--session',
          'claude-code:exited-outside-session',
        ],
      })
      const outside = await titan.task({ key: 'outside-refusal' })
      const {
        page,
        card,
      } = await openChat({
        titanId: titan.id,
        taskId: outside.id,
      })
      await sendToWorker({
        card,
        text: 'Try the outside route',
      })
      await card.getByRole('alert').filter({ hasText: 'process exited' })
        .waitFor()
      await expect.poll(() => page.getByText(
        'process exited',
        { exact: false },
      ).count()).toBe(1)
      await showsStatus({
        card,
        label: 'Idle',
      })
      expect(await card.locator('.working-dots').count()).toBe(0)

      return
    }

    await titan.owner({
      args: [
        'titan',
        'set',
        '--session',
        'claude-code:exited-outside-session',
      ],
    })
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
    })
    const chat = titanChatOf({
      page,
      titanId: titan.id,
    })
    await sendToTitan({
      chat,
      text: 'Try the outside Titan route',
    })
    const reason = 'This Titan already has an outside agent. Continue it in its own harness.'
    await chat.getByRole('alert').filter({ hasText: reason })
      .waitFor()
    await expect.poll(() => page.getByText(
      reason,
      { exact: false },
    ).count()).toBe(1)
    await chat.getByLabel(
      'Titan status',
      { exact: true },
    ).waitFor({ state: 'detached' })
    await chat.getByRole(
      'button',
      {
        name: 'Retry',
        exact: true,
      },
    ).click()
    await until({
      what: 'the outside Titan retry to record a second refusal',
      check: () => readEvents({ titanId: titan.id }).filter(event => event.type === 'titan.input' && event.data.state === 'failed').length === 2,
    })
    await chat.getByRole(
      'button',
      {
        name: 'Retry',
        exact: true,
      },
    ).waitFor()
    await expect.poll(() => page.getByText(
      reason,
      { exact: false },
    ).count()).toBe(1)
    await page.reload()
    await chat.getByRole(
      'button',
      {
        name: 'Retry',
        exact: true,
      },
    ).waitFor()
    await chat.getByRole(
      'button',
      {
        name: 'Remove message',
        exact: true,
      },
    ).waitFor()
    await expect.poll(() => page.getByText(
      reason,
      { exact: false },
    ).count()).toBe(1)
    await chat.getByLabel(
      'Titan status',
      { exact: true },
    ).waitFor({ state: 'detached' })
  },
)

test(
  'the open card shows the done Titan set over a worker blocked line, and the Oracle preview its retention deadline',
  async () => {
    const titan = await othrys.titan()
    await titan.startTask({ key: 'blocked-in-done' })
    await until({
      what: 'the worker turn to end',
      check: async () => (await titan.task({ key: 'blocked-in-done' })).status === 'idle',
    })
    await workerLine({
      titan,
      key: 'blocked-in-done',
      line: 'blocked: Waiting for a missing fixture',
    })
    expect((await titan.task({ key: 'blocked-in-done' })).status).toBe('blocked')
    const task = await titan.task({ key: 'blocked-in-done' })
    await titan.owner({
      args: [
        'outcome',
        task.id,
        'done',
        '--note',
        'Owner closed the work',
      ],
    })
    expect((await titan.task({ key: 'blocked-in-done' })).status).toBe('done')
    const {
      page,
      card,
    } = await openChat({
      titanId: titan.id,
      taskId: task.id,
    })
    await card.locator('.agent-activity[aria-label="Done"]').waitFor()
    await page.locator('.oracle-trigger').click()
    await page.getByRole(
      'dialog',
      { name: 'Oracle' },
    ).getByRole(
      'combobox',
      { name: 'Oracle' },
    )
      .fill('blocked-in-done')
    await expect.poll(() => page.locator('.oracle-card .agent-activity').getAttribute('aria-label')).toMatch(/^Hidden in \d+m$/)
    const oracleColor = await colorOf({
      shown: page.locator('.oracle-card .agent-activity'),
      tone: 'green',
    })
    expect(oracleColor.actual).toBe(oracleColor.expected)
  },
)
