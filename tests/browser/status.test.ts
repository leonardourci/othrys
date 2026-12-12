import { observedStatus } from '#web-tasks/observed-status.ts'
import { readEvents } from '#core/event-log.ts'
import { existsSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { beforeAll, expect, test } from 'vitest'
import { chrome, fillComposer } from './chrome.ts'
import { openHomePage } from '../setup/home-page.ts'
import { workerLine } from '../setup/worker-log.ts'
import { startOthrys, until, type Othrys } from '../setup/othrys.ts'

let othrys: Othrys
const EXITED_PROCESS_PID = '2147483647'
beforeAll(async () => {
  othrys = await startOthrys()
})

async function openChat({
  titanId,
  taskId,
}: {
  titanId: string
  taskId: string
}) {
  const selector = `[data-titan="${titanId}"] [data-task="${taskId}"]`
  await chrome({
    args: [
      'open',
      `http://127.0.0.1:${othrys.port()}/titan/${titanId}/`,
    ],
  })
  await chrome({
    script: `
    await page.wait(${JSON.stringify(`${selector} .card-open`)}, 5000);
    await page.click(${JSON.stringify(`${selector} .card-open`)});
    await page.wait(${JSON.stringify(`${selector} [aria-label="Message worker"]`)}, 5000);
  `,
  })

  return selector
}

async function status({
  selector,
  label,
}: {
  selector: string
  label: string
}) {
  if (label === 'Idle') {
    await chrome({
      script: `
      await page.wait(${JSON.stringify(`${selector} .agent-activity[aria-label="Idle"]`)}, 5000);
      await page.wait(${JSON.stringify(`${selector}:not(:has([aria-label="Worker status"]))`)}, 5000);
    `,
    })

    return
  }

  const result = await chrome({
    script: `
    await page.wait(${JSON.stringify(`${selector} .agent-activity[aria-label="${label}"]`)}, 5000);
    const chat = ${JSON.stringify(`${selector} [aria-label="Worker status"][data-status="${label}"]`)};
    await page.wait(chat, 5000);
    console.log(await page.eval(() => document.querySelector(${JSON.stringify(`${selector} [aria-label="Worker status"]`)})?.textContent));
  `,
  })
  expect(result).toBe(label)
}

async function recordBadges({ selectors }: { selectors: Record<string, string> }) {
  await chrome({
    script: `
    await page.eval(() => {
      window.badgeFrames = [];
      window.sendFrames = {};
      window.heldSends = [];
      window.sendSocketMessage = WebSocket.prototype.send;
      WebSocket.prototype.send = function(message) {
        const command = JSON.parse(message);
        if (command.type === 'command' && command.args?.[0] === 'send' && (command.name === 'titan' || command.name === 'task')) {
          window.heldSends.push({ socket: this, message });
        } else {
          window.sendSocketMessage.call(this, message);
        }
      };
      const readBadges = () => Object.fromEntries(Object.entries(${JSON.stringify(selectors)})
        .map(([name, selector]) => [name, document.querySelector(selector)?.textContent]));
      document.addEventListener('click', event => {
        const button = event.target.closest?.('button');
        const send = button?.matches('[aria-label="Send reply"], [aria-label="Send to worker"]');
        if (!send) return;
        const target = button.closest('.titan-chat') ? 'titan' : 'worker';
        window.sendFrames[target] = window.badgeFrames.length;
        window.firstSentFrame = new Promise(resolve => requestAnimationFrame(() => resolve(readBadges())));
      }, true);
      const sample = () => {
        window.badgeFrames.push(readBadges());
        requestAnimationFrame(sample);
      };
      requestAnimationFrame(sample);
    });
  `,
  })
}

async function releaseSends() {
  await chrome({
    script: `
    await page.eval(() => {
      for (const {socket, message} of window.heldSends.splice(0)) window.sendSocketMessage.call(socket, message);
    });
  `,
  })
}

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

test(
  'pending sends to ended and interrupted sessions show Starting…',
  async () => {
    const titan = await othrys.titan()
    const key = 'pending-restart'
    await titan.startTask({ key })
    const task = await titan.task({ key })
    const page = await openHomePage({
      port: othrys.port(),
      titanId: titan.id,
    })
    const card = await until({
      what: 'the worker session to be idle',
      check: () => {
        const current = page.read().home.scopes[titan.id]?.state.cards[task.id]

        return current?.sessionActivity === 'finished' ? current : undefined
      },
    }).finally(() => page.close())

    for (const sessionActivity of [
      'ended',
      'interrupted',
    ] as const) {
      expect(observedStatus({
        card: {
          ...card,
          sessionActivity,
        },
        pending: {},
      }).text).toBe('starting…')
    }
  },
)

test(
  'a send the server has not accepted shows Sending… and an accepted one waits for Claude…',
  async () => {
    const titan = await othrys.titan()
    const key = 'pending-ack'
    await titan.startTask({ key })
    const task = await titan.task({ key })
    const page = await openHomePage({
      port: othrys.port(),
      titanId: titan.id,
    })
    const card = await until({
      what: 'the worker session to be idle',
      check: () => {
        const current = page.read().home.scopes[titan.id]?.state.cards[task.id]

        return current?.sessionActivity === 'finished' ? current : undefined
      },
    }).finally(() => page.close())

    expect(observedStatus({
      card,
      pending: { accepted: false },
    }).text).toBe('sending…')
    expect(observedStatus({
      card,
      pending: { accepted: true },
    }).text).toMatch(/^waiting for .+…$/)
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
    const selector = await openChat({
      titanId: titan.id,
      taskId: task.id,
    })
    await status({
      selector,
      label: 'Idle',
    })
    await observe({ activity: 'working' })
    await status({
      selector,
      label: 'Thinking',
    })
    await observe({ activity: 'finished' })
    await status({
      selector,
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
    const titanChat = `[data-titan="${titan.id}"] .titan-chat`
    const badge = `${titanChat} [aria-label="Titan status"]`
    await chrome({
      script: `
      await page.open(${JSON.stringify(`http://127.0.0.1:${othrys.port()}/titan/${titan.id}/`)});
      await page.wait('${titanChat} [aria-label="Reply to Titan"]', 5000);
      await page.wait('${titanChat}:not(:has([aria-label="Titan status"]))', 5000);
    `,
    })
    await recordBadges({ selectors: { titan: badge } })

    for (const {
      text,
      label,
      tool,
    } of turns) {
      const pendingLabel = 'Sending…'
      const turn = othrys.claude.plan({
        titan: titan.id,
        text,
        tool,
        hold: true,
      })

      try {
        const started = await chrome({
          script: `
          await page.eval(() => { window.badgeFrames = []; });
          ${fillComposer({
            selector: `${titanChat} [aria-label="Reply to Titan"]`,
            text,
          })}
          await page.wait('${titanChat} [aria-label="Send reply"]:not(:disabled)', 5000);
          await page.click('${titanChat} [aria-label="Send reply"]');
          console.log(JSON.stringify(await page.eval(() => window.firstSentFrame)));
        `,
        })
        expect(JSON.parse(started)).toEqual({ titan: pendingLabel })
        await releaseSends()
        const sampled = await chrome({
          script: `
          await page.wait('${badge}[data-status="${label}"]', 5000);
          await page.eval(() => new Promise(requestAnimationFrame));
          console.log(JSON.stringify(await page.eval(() => ({
            active: window.badgeFrames.filter(frame => frame.titan === ${JSON.stringify(label)}).length,
            interrupted: window.badgeFrames.slice(window.sendFrames.titan).filter(frame => ![${JSON.stringify(pendingLabel)}, 'Waiting for Claude…', 'Starting…', 'Thinking', 'Working'].includes(frame.titan)),
          }))));
        `,
        })
        expect(JSON.parse(sampled).active).toBeGreaterThan(0)
        expect(JSON.parse(sampled).interrupted).toEqual([])
      } finally {
        turn.release()
      }

      await chrome({ script: `await page.wait('${titanChat}:not(:has([aria-label="Titan status"]))', 5000);` })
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
      await status({
        selector: original,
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
      const selector = await openChat({
        titanId: target.id,
        taskId: task.id,
      })
      await status({
        selector,
        label: 'Working',
      })
      const text = 'Continue in the destination Titan'
      await chrome({
        script: `
        ${fillComposer({
          selector: `${selector} [aria-label="Message worker"]`,
          text,
        })}
        await page.wait(${JSON.stringify(`${selector} [aria-label="Send to worker"]:not(:disabled)`)}, 5000);
        await page.click(${JSON.stringify(`${selector} [aria-label="Send to worker"]`)});
      `,
      })
      await until({
        what: 'the original worker receives the destination composer message',
        check: () => worker.received.some(message => message.includes(text)),
      })
      expect(worker.received.filter(message => message.includes(text))).toHaveLength(1)
      expect(worker.closed).toBe(false)
      held.release()
      await status({
        selector,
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
  'a saved idea without a project starts its worker from its chat in a scratch folder of its own',
  async () => {
    const titan = await othrys.titan()
    const { card } = await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--key',
        'idea-chat',
        '--title',
        'Idea from chat',
      ],
    })
    const selector = await openChat({
      titanId: titan.id,
      taskId: card.id,
    })
    await chrome({
      script: `
      ${fillComposer({
        selector: `${selector} [aria-label="Message worker"]`,
        text: 'Start on the idea',
      })}
      await page.wait(${JSON.stringify(`${selector} [aria-label="Send to worker"]:not(:disabled)`)}, 5000);
      await page.click(${JSON.stringify(`${selector} [aria-label="Send to worker"]`)});
    `,
    })
    const scratch = join(
      process.env.OTHRYS_HOME!,
      'runtime',
      'tasks',
      card.id,
      'scratch',
    )
    await until({
      what: 'the idea worker’s scratch folder to exist',
      check: () => existsSync(scratch),
    })
    const worker = await titan.agent({ cwd: realpathSync(scratch) })
    await until({
      what: 'the idea worker to receive the first message',
      check: () => worker.received.some(text => text.includes('Start on the idea')),
    })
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
    const selector = await openChat({
      titanId: titan.id,
      taskId: task.id,
    })
    await recordBadges({
      selectors: {
        pill: `${selector} .activity-text`,
        task: `${selector} [aria-label="Worker status"]`,
      },
    })

    const firstSend = await chrome({
      script: `
      ${fillComposer({
        selector: `${selector} [aria-label="Message worker"]`,
        text: 'Start the never-attached worker',
      })}
      await page.wait(${JSON.stringify(`${selector} [aria-label="Send to worker"]:not(:disabled)`)}, 5000);
      await page.click(${JSON.stringify(`${selector} [aria-label="Send to worker"]`)});
      console.log(JSON.stringify(await page.eval(() => window.firstSentFrame)));
    `,
    })
    expect(JSON.parse(firstSend)).toEqual({
      pill: 'Sending…',
      task: 'Sending…',
    })
    expect((await titan.task({ key: 'live-badges' })).agent).toBeUndefined()
    await releaseSends()
    await status({
      selector,
      label: 'The copy command of live-badges failed: no copy',
    })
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
    const selector = await openChat({
      titanId: titan.id,
      taskId: task.id,
    })
    await status({
      selector,
      label: 'Idle',
    })
    await recordBadges({
      selectors: {
        pill: `${selector} .activity-text`,
        task: `${selector} [aria-label="Worker status"]`,
      },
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

      try {
        const started = await chrome({
          script: `
          await page.eval(() => { window.badgeFrames = []; });
          ${fillComposer({
            selector: `${selector} [aria-label="Message worker"]`,
            text,
          })}
          await page.wait(${JSON.stringify(`${selector} [aria-label="Send to worker"]:not(:disabled)`)}, 5000);
          await page.click(${JSON.stringify(`${selector} [aria-label="Send to worker"]`)});
          console.log(JSON.stringify(await page.eval(() => window.firstSentFrame)));
        `,
        })
        expect(JSON.parse(started)).toEqual({
          pill: 'Sending…',
          task: 'Sending…',
        })

        await releaseSends()
        await status({
          selector,
          label,
        })
        const sampled = await chrome({
          script: `
          await page.eval(() => new Promise(requestAnimationFrame));
          console.log(JSON.stringify(await page.eval(() => {
            const frames = window.badgeFrames.slice(window.sendFrames.worker);
            const active = ['Sending…', 'Waiting for Claude…', 'Thinking', 'Working'];
            return {
              active: frames.filter(frame => frame.pill === ${JSON.stringify(label)} && frame.task === ${JSON.stringify(label)}).length,
              interrupted: frames.filter(frame => !active.includes(frame.pill) || !active.includes(frame.task)),
              disagreements: frames.filter(frame => frame.pill !== frame.task),
            };
          })));
        `,
        })
        expect(JSON.parse(sampled).active).toBeGreaterThan(0)
        expect(JSON.parse(sampled).interrupted).toEqual([])
        expect(JSON.parse(sampled).disagreements).toEqual([])
        expect((await titan.task({ key: 'live-badges' })).status).toBe('running')
      } finally {
        turn.release()
      }

      await status({
        selector,
        label: 'Idle',
      })
      expect((await titan.task({ key: 'live-badges' })).status).toBe('idle')
    }
  },
)

test(
  'a refused turn replaces the pending Titan and worker badges with its error',
  async () => {
    const titan = await othrys.titan()
    const titanChat = `[data-titan="${titan.id}"] .titan-chat`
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
    const selector = await openChat({
      titanId: titan.id,
      taskId: task.id,
    })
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
    await chrome({
      script: `
      ${fillComposer({
        selector: `${titanChat} [aria-label="Reply to Titan"]`,
        text: 'Refuse Titan badge turn',
      })}
      await page.click('${titanChat} [aria-label="Send reply"]');
    `,
    })
    await recordBadges({
      selectors: {
        pill: `${selector} .activity-text`,
        task: `${selector} [aria-label="Worker status"]`,
      },
    })
    const pending = await chrome({
      script: `
      ${fillComposer({
        selector: `${selector} [aria-label="Message worker"]`,
        text: 'Refuse worker badge turn',
      })}
      await page.wait(${JSON.stringify(`${selector} [aria-label="Send to worker"]:not(:disabled)`)}, 5000);
      await page.click(${JSON.stringify(`${selector} [aria-label="Send to worker"]`)});
      console.log(JSON.stringify(await page.eval(() => window.firstSentFrame)));
      await page.eval(() => { WebSocket.prototype.send = window.sendSocketMessage; });
    `,
    })
    expect(JSON.parse(pending)).toEqual({
      pill: 'Sending…',
      task: 'Sending…',
    })
    await releaseSends()
    const result = await chrome({
      script: `
      await page.wait('${titanChat} [aria-label="Titan status"][data-status*="refused this turn"]', 5000);
      await page.wait(${JSON.stringify(`${selector} .agent-activity[aria-label*="refused this turn"]`)}, 5000);
      await page.wait(${JSON.stringify(`${selector} [aria-label="Worker status"][data-status*="refused this turn"]`)}, 5000);
      console.log(await page.eval(() => document.querySelectorAll(${JSON.stringify(`${titanChat} .chat-running-status .working-dots, ${selector} .chat-running-status .working-dots`)}).length));
    `,
    })
    expect(result).toBe('0')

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
      await status({
        selector,
        label: 'Thinking',
      })
    } finally {
      resumed.release()
    }

    await status({
      selector,
      label: 'Idle',
    })
    const recovery = othrys.codex.plan({
      titan: titan.id,
      text: 'Recover Titan badge turn',
      hold: true,
    })

    try {
      await chrome({
        script: `
        ${fillComposer({
          selector: `${titanChat} [aria-label="Reply to Titan"]`,
          text: 'Recover Titan badge turn',
        })}
        await page.click('${titanChat} [aria-label="Send reply"]');
        await page.wait('${titanChat} [data-status="Thinking"]', 5000);
      `,
      })
    } finally {
      recovery.release()
    }

    await chrome({ script: `await page.wait('${titanChat}:not(:has([aria-label="Titan status"]))', 5000);` })
  },
)

test(
  'an exited outside worker shows its delivery error on the pill and chat',
  async () => {
    const titan = await othrys.titan()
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
    const outsideSelector = await openChat({
      titanId: titan.id,
      taskId: outside.id,
    })
    const outsideFailure = await chrome({
      script: `
      ${fillComposer({
        selector: `${outsideSelector} [aria-label="Message worker"]`,
        text: 'Try the outside route',
      })}
      await page.wait(${JSON.stringify(`${outsideSelector} [aria-label="Send to worker"]:not(:disabled)`)}, 5000);
      await page.click(${JSON.stringify(`${outsideSelector} [aria-label="Send to worker"]`)});
      await page.wait(${JSON.stringify(`${outsideSelector} .agent-activity[aria-label*="process exited"]`)}, 5000);
      await page.wait(${JSON.stringify(`${outsideSelector} [aria-label="Worker status"][data-status*="process exited"]`)}, 5000);
      console.log(await page.eval(() => document.querySelectorAll(${JSON.stringify(`${outsideSelector} .working-dots`)}).length));
    `,
    })
    expect(outsideFailure).toBe('0')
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
    expect((await titan.task({ key: 'blocked-in-done' })).status).toBe('idle')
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
    const selector = await openChat({
      titanId: titan.id,
      taskId: task.id,
    })
    const labels = await chrome({
      script: `
      await page.wait(${JSON.stringify(`${selector} .agent-activity`)}, 5000);
      const card = await page.eval(() => document.querySelector(${JSON.stringify(`${selector} .agent-activity`)})?.getAttribute('aria-label'));
      await page.click('.oracle-trigger');
      await page.wait('dialog[aria-label="Oracle"] [role="combobox"][aria-label="Oracle"]', 5000);
      await page.fill('dialog[aria-label="Oracle"] [role="combobox"][aria-label="Oracle"]', 'blocked-in-done');
      await page.wait('.oracle-card .agent-activity', 5000);
      const preview = await page.eval(() => document.querySelector('.oracle-card .agent-activity')?.getAttribute('aria-label'));
      console.log(JSON.stringify({ card, preview }));
    `,
    })
    const {
      card,
      preview,
    } = JSON.parse(labels)
    expect(card).toBe('Done')
    expect(preview).toMatch(/^Hidden in \d+m$/)
  },
)
