// Runs for: apps/server/accounts, apps/server/agents, apps/server/messages, apps/server/titan, apps/server/workers, apps/web/src/accounts, apps/web/src/agents, skills
// Holds: starting workers and choosing their account, hiding and unhiding a task from the CLI, replies and refused messages, full-access launches without built-in user-input tools, resumed turns and context readings through compactions and restarts, on Claude and Codex.
import { taskFolder, taskStateText } from '../setup/task-folder.ts'
import { editSettings, limitAccounts, savedSettings } from '../setup/settings-file.ts'
import { othrysHome } from '#store/paths.ts'
import { loadTitan } from '#store/store.ts'
import { taskChildren } from '#workers/task-runtime.ts'
import { localToken, processStart } from '#app/server-state.ts'
import { foldWorkerLog } from '#messages/worker-log.ts'
import { withWriter } from '#store/writer.ts'
import { quietNativeWatch } from '../setup/watch.ts'
import { prepareWorkerLogFile, workerLine } from '../setup/worker-log.ts'
import { useFakeClock } from '../setup/clock.ts'
import { loginClis } from '../setup/login-clis.ts'
import { execFile, spawn } from 'node:child_process'
import { promisify } from 'node:util'
import { WAIT_MS } from '../setup/until.ts'
import { once } from 'node:events'
import { constants, openSync, statSync, appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, renameSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { beforeAll, beforeEach, expect, onTestFinished, test, vi } from 'vitest'
import { base } from '#cli/command-meta.ts'
import { appendActivity, readActivity } from '#store/activity-log.ts'
import type { TitanEvent, TitanState } from '#store/model.ts'
import { emptyTitan } from '#store/empty-titan.ts'
import { reduce, replayOwned } from '#store/reducer.ts'
import { EVENT_VERSION } from '#store/events.ts'
import { applySessionMove } from '#workers/reduce.ts'
import { spendFor, spendInputs } from '#accounts/task-spend.ts'
import { inbox } from '#messages/update-queue.ts'
import { readTranscriptRecord } from '#agents/transcripts.ts'
import { WORKER_RESUME } from '#workers/host.ts'
import { claudeProvider } from '#agents/claude.ts'
import { codexProvider } from '#agents/codex.ts'
import { codexProcesses } from '#agents/codex-processes.ts'
import { commandProvider } from '#agents/command-provider.ts'
import { piProvider } from '#agents/pi.ts'
import { localRunner } from '#runner/local.ts'
import type { HostedEvent, HostedSession } from '#agents/provider.ts'
import { mainAnswers } from '#workers/session-seam.ts'
import { fakeClaude, fakeCodex } from '../setup/agents.ts'
import { answerQuota, forgetQuota } from '../setup/quota.ts'
import { CLI, othrys as runOthrys, parsed, operation, startOthrys, until, type AgentSession, type Titan, type Othrys } from '../setup/othrys.ts'
import { removeScratch } from '../setup/scratch.ts'

const REPLY_ID = '0b9e6a52-3c1d-4c8f-9a51-2f7f1d3c6e10'

vi.mock(
  'node:fs',
  async () => {
    const filesystem = await vi.importActual<typeof import('node:fs')>('node:fs')

    return {
      ...filesystem,
      openSync: vi.fn(filesystem.openSync),
    }
  },
)

let othrys: Othrys

beforeAll(async () => {
  othrys = await startOthrys({
    codexConfig: {
      features: {
        apps: true,
        plugins: true,
        image_generation: true,
      },
      web_search: 'live',
      mcp_servers: { example: { command: 'example' } },
      plugins: {
        example: {
          enabled: true,
          mcp_servers: { bundled: {} },
        },
      },
    },
  })
})

beforeEach(forgetQuota)

function truncateLogsBeforeDecision({
  log,
  record,
}: {
  log: string
  record({ line }: { line: string }): boolean
}) {
  const lines = readFileSync(
    log,
    'utf8',
  ).split('\n')
  const lost = lines.findIndex(line => record({ line }))
  expect(lost).toBeGreaterThan(0)
  const lostDecision = lines[lost]

  if (lostDecision === undefined) {
    throw new Error('Missing decision at crash boundary')
  }

  writeFileSync(
    log,
    `${lines.slice(
      0,
      lost,
    ).join('\n')}\n`,
  )
  const cutAt: string = JSON.parse(lostDecision).at
  const activity = join(
    dirname(log),
    'activity.log',
  )

  if (!existsSync(activity)) {
    return
  }

  const turns = readFileSync(
    activity,
    'utf8',
  ).trimEnd()
    .split('\n')
  const firstLost = turns.findIndex(line => JSON.parse(line).at >= cutAt)
  const kept = firstLost === -1 ? turns : turns.slice(
    0,
    firstLost,
  )
  writeFileSync(
    activity,
    kept.map(line => `${line}\n`).join(''),
  )
}

test(
  'a malformed activity record leaves the file intact and stops further appends',
  () => {
    const dir = mkdtempSync(join(
      tmpdir(),
      'othrys-activity-',
    ))
    onTestFinished(() => rmSync(
      dir,
      {
        recursive: true,
        force: true,
      },
    ))
    const path = join(
      dir,
      'activity.log',
    )
    const fact = {
      at: '2026-01-01T00:00:00.000Z',
      by: 'daemon' as const,
      t: 'activity',
      id: 'missing-session',
    }
    const original = `${JSON.stringify({
      ...fact,
      n: 1,
    })}\n${JSON.stringify({
      ...fact,
      id: 'next',
      n: 2,
    })}\n`
    writeFileSync(
      path,
      original,
    )

    const activity = readActivity({
      path,
      readOnly: false,
    })
    expect(activity.entries).toEqual([])
    appendActivity({
      activity,
      facts: [
        {
          ...fact,
          id: 'new-turn',
        },
      ],
    })
    expect(readFileSync(
      path,
      'utf8',
    )).toBe(original)
  },
)

test(
  'replaying an attachment to a missing or occupied task preserves its sessions and undo state',
  () => {
    const session = 'codex:worker'
    const state: TitanState = {
      v: EVENT_VERSION,
      seq: 0,
      cards: {},
      keys: {},
      eventIds: {},
      undone: {},
      sessions: {
        [session]: {
          id: session,
          agent: {
            provider: 'codex',
            sessionId: 'worker',
          },
          originCardId: 'original',
          taskId: null,
          attention: [],
          sourceRefs: [],
        },
      },
    }
    applySessionMove({
      state,
      event: {
        ...base({
          state,
          cardId: 'missing',
          meta: {
            at: '2026-01-01T00:00:00.000Z',
            actor: 'owner',
            id: 'undo-detach',
          },
        }),
        type: 'task.session',
        undoes: 'detach',
        data: {
          session,
          before: null,
          after: 'missing',
        },
      },
    })

    expect(state.sessions?.[session]?.taskId).toBeNull()
    expect(state.undone).toEqual({})

    const task = 'occupied'
    const current = 'codex:current'
    const meta = {
      at: '2026-01-01T00:00:00.000Z',
      actor: 'owner',
    }
    replayOwned({
      state,
      events: [
        {
          ...base({
            state,
            cardId: task,
            meta: {
              ...meta,
              id: 'create-occupied-task',
            },
          }),
          type: 'task.created',
          data: {
            key: task,
            title: 'Occupied task',
          },
        },
      ],
    })
    applySessionMove({
      state,
      event: {
        ...base({
          state,
          cardId: task,
          meta: {
            ...meta,
            id: 'start-current-worker',
          },
        }),
        type: 'task.session',
        data: {
          session: current,
          before: null,
          after: task,
          started: {
            agent: {
              provider: 'codex',
              sessionId: 'current',
              host: 'othrys',
            },
            settings: {},
          },
        },
      },
    })
    applySessionMove({
      state,
      event: {
        ...base({
          state,
          cardId: task,
          meta: {
            ...meta,
            id: 'undo-detach-into-occupied-task',
          },
        }),
        type: 'task.session',
        undoes: 'detach',
        data: {
          session,
          before: null,
          after: task,
        },
      },
    })

    expect(state.cards[task]?.agent?.sessionId).toBe('current')
    expect(state.sessions?.[current]?.taskId).toBe(task)
    expect(state.sessions?.[session]?.taskId).toBeNull()
    expect(state.undone).toEqual({})
  },
)

test(
  'task spend adds the latest costs across sessions and counts sessions without a saved cost',
  () => {
    const state = emptyTitan()
    const turn = ({
      session,
      cost,
    }: {
      session: string
      cost?: number
    }): TitanEvent => ({
      ...base({
        state,
        cardId: 'priced',
        meta: {
          at: '2026-12-04T00:00:00.000Z',
          actor: 'othrys',
        },
      }),
      type: 'session.observed',
      data: {
        task: 'priced',
        run: {
          session,
          harness: 'claude-code',
          cost,
        },
        fields: {
          agent: {
            provider: 'claude-code',
            sessionId: session,
          },
          activity: 'finished',
        },
      },
    })
    const spend = spendFor({
      inputs: spendInputs({
        state,
        events: [
          turn({
            session: 'crashed',
            cost: 0.25,
          }),
          turn({
            session: 'crashed',
            cost: 0.4,
          }),
          turn({
            session: 'crashed',
            cost: 0,
          }),
          turn({
            session: 'free',
            cost: 0,
          }),
          turn({
            session: 'another-paid-session',
            cost: 0.1,
          }),
          turn({ session: 'unpriced' }),
          turn({ session: 'unpriced' }),
        ],
        tasks: ['priced'],
      }),
    }).priced
    expect(spend).toMatchObject({
      cost: 0.5,
      costNotRecorded: 1,
    })
  },
)

test(
  'a session observation leaves the cards of other sessions untouched',
  () => {
    const at = '2026-01-01T00:00:00.000Z'
    let state = emptyTitan()

    for (const [
      index,
      key,
    ] of [
        'observed',
        'other',
      ].entries()) {
      state = reduce({
        state,
        event: {
          v: EVENT_VERSION,
          seq: index + 1,
          id: `create:${key}`,
          at,
          actor: 'cli',
          cardId: key,
          type: 'task.edited',
          data: {
            key,
            title: key,
          },
        },
      })
    }

    const next = reduce({
      state,
      event: {
        v: EVENT_VERSION,
        seq: 3,
        id: 'observed',
        at,
        actor: 'othrys',
        cardId: 'observed',
        type: 'session.observed',
        data: {
          task: 'observed',
          fields: {
            agent: {
              provider: 'claude',
              sessionId: 'observed-session',
            },
            activity: 'working',
          },
        },
      },
    })

    expect(next.sessions?.['claude:observed-session']?.taskId).toBe('observed')
    expect(next.cards.observed).not.toBe(state.cards.observed)
    expect(next.cards.other).toBe(state.cards.other)
  },
)

test(
  'replaying an undone task edit with an earlier session records its undo',
  () => {
    const state: TitanState = {
      v: EVENT_VERSION,
      seq: 0,
      cards: {},
      keys: {},
      eventIds: {},
      undone: {},
    }
    const meta = {
      at: '2026-01-01T00:00:00.000Z',
      actor: 'owner',
    }
    replayOwned({
      state,
      events: [
        {
          ...base({
            state,
            cardId: 'task',
            meta: {
              ...meta,
              id: 'create',
            },
          }),
          type: 'task.created',
          data: {
            key: 'task',
            title: 'Changed',
          },
        },
      ],
    })
    replayOwned({
      state,
      events: [
        {
          ...base({
            state,
            cardId: 'task',
            meta: {
              ...meta,
              id: 'undo-edit',
            },
          }),
          type: 'task.edited',
          undoes: 'edit',
          data: {
            key: 'task',
            title: 'Original',
            agent: {
              provider: 'codex',
              sessionId: 'earlier',
            },
            before: { title: 'Changed' },
          },
        },
      ],
    })

    expect(state.cards.task?.title).toBe('Original')
    expect(state.undone.edit).toBe('undo-edit')
  },
)

test(
  'a reused provider session keeps its current worker and a retry starts the requested task',
  async () => {
    const titan = await othrys.titan()
    const { worker } = await titan.startTask({
      key: 'original-worker',
      harness: 'codex',
    })
    const folder = titan.folder({ name: 'next-worker' })
    const created = await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--title',
        'Next worker',
        '--folder',
        folder,
      ],
    })
    const task = created.card.id as string
    const args = [
      'task',
      'start',
      task,
      '--harness',
      'codex',
      '--event-id',
      'reused-provider',
    ]
    othrys.codex.reuseNextSession({ id: worker.id })
    const pending = await titan.owner({ args })
    expect(pending).toMatchObject({
      task,
      launch: 'pending',
      session: `codex:${worker.id}`,
    })
    expect(pending.information).toContain('existing session')
    expect(pending.help).toEqual(expect.arrayContaining([expect.stringContaining('Retry the same start request')]))
    expect((await titan.task({ key: 'original-worker' })).worker).toBe(`codex:${worker.id}`)
    expect((await titan.task({ key: task })).worker).toBe('none: not started')
    expect(worker.closed).toBe(false)
    await titan.owner({ args })
    const next = await until({
      what: 'the retry to start a fresh worker',
      check: () => othrys.codex.sessions.find(session =>
        session.cwd === folder && !session.closed && session.answered > 0),
    })
    expect(next.id).not.toBe(worker.id)
    expect((await titan.task({ key: task })).worker).toBe(`codex:${next.id}`)
    expect((await titan.task({ key: 'original-worker' })).worker).toBe(`codex:${worker.id}`)
    const followUp = 'Continue on the original worker.'
    await titan.owner({
      args: [
        'reply',
        'original-worker',
        '--text',
        followUp,
      ],
    })
    await until({
      what: 'the original worker to receive its follow-up',
      check: () => worker.received.some(text => text.includes(followUp)),
    })
  },
)

test(
  'a detached hosted worker finishes without changing its old task and keeps its activity after restart',
  async () => {
    const titan = await othrys.titan()
    const folder = titan.folder({ name: 'detached-worker' })
    await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--key',
        'detached-worker',
        '--title',
        'Detached worker',
        '--folder',
        folder,
      ],
    })
    const held = othrys.claude.plan({
      titan: titan.id,
      partial: 'Still checking the export',
      hold: true,
    })
    onTestFinished(() => held.release())
    await titan.owner({
      args: [
        'task',
        'start',
        'detached-worker',
      ],
    })
    const worker = await titan.agent({ cwd: folder })
    const session = `claude-code:${worker.id}`
    const activity = () => (loadTitan({
      titanId: titan.id,
    }).state.sessions?.[session]?.sessionActivity)
    await until({
      what: 'the held worker turn',
      check: () => worker.received.length === 1,
    })
    expect(activity()).toBe('working')
    await titan.owner({
      args: [
        'task',
        'detach',
        'detached-worker',
      ],
    })
    held.release()
    await until({
      what: 'the detached session to finish',
      check: () => activity() === 'finished',
    })
    expect((await titan.task({ key: 'detached-worker' })).worker).toMatch(/^none(?::|$)/)
    await othrys.restart()
    expect(activity()).toBe('finished')
    expect((await titan.task({ key: 'detached-worker' })).worker).toMatch(/^none(?::|$)/)
  },
)

test(
  'registered hosted workers keep native features and connections without grants, while browser remains opt-in',
  async () => {
    process.env.PASEO_PASSWORD = 'synthetic-paseo-password'
    onTestFinished(() => {
      delete process.env.PASEO_PASSWORD
    })
    const titan = await othrys.titan()
    const { worker: codex } = await titan.startTask({
      key: 'native-codex',
      harness: 'codex',
    })
    expect(codex.env.PASEO_PASSWORD).toBeUndefined()
    expect(codex.env.CODEX_HOME).toBe(join(
      process.env.TMPDIR!,
      'othrys-run',
      'codex-login',
    ))
    expect(codex.config).not.toHaveProperty('features.apps')
    expect(codex.config).not.toHaveProperty('features.plugins')
    expect(codex.config).not.toHaveProperty('features.image_generation')
    expect(codex.config).toHaveProperty(
      'features.default_mode_request_user_input',
      false,
    )
    expect(codex.security).toMatchObject({
      approvalPolicy: 'never',
      sandbox: 'danger-full-access',
    })
    expect(codex.turnSecurity).toContainEqual(expect.objectContaining({
      approvalPolicy: 'never',
      sandboxPolicy: { type: 'dangerFullAccess' },
      collaborationMode: expect.objectContaining({ mode: 'default' }),
    }))
    expect(codex.config).not.toHaveProperty('web_search')
    expect(codex.config).not.toHaveProperty('mcp_servers')
    expect(codex.config).not.toHaveProperty('plugins')
    expect(codex.config).not.toHaveProperty('skills.config')
    expect(codex.env.CHROME_DEVTOOLS_AXI_SESSION).toBeUndefined()
    expect(codex.instructions).not.toContain('append needs-you: <request> to worker.log')

    const { worker: claude } = await titan.startTask({ key: 'native-claude' })
    expect(claude.config).toMatchObject({
      permissionMode: 'bypassPermissions',
      permissionPrompts: 'none',
      allowDangerouslySkipPermissions: true,
      disallowedTools: ['AskUserQuestion'],
      tools: {
        type: 'preset',
        preset: 'claude_code',
      },
      settingSources: [
        'user',
        'project',
        'local',
      ],
    })
    expect(claude.config?.strictMcpConfig).toBeUndefined()
    expect(claude.config?.mcpServers).toBeUndefined()
    expect(claude.config?.plugins).toBeUndefined()
    expect(claude.config?.settings).not.toHaveProperty('enabledPlugins')

    expect((await titan.owner({
      args: [
        'task',
        'tools',
        'native-codex',
        '--available',
      ],
    })).tools).toEqual(['browser'])
    expect((await titan.ownerRefused({
      args: [
        'task',
        'tools',
        'native-codex',
        '--grant',
        'mcp:example',
      ],
    })).code).toBe('VALIDATION_ERROR')
    expect((await titan.ownerRefused({
      args: [
        'task',
        'tools',
        'native-codex',
        '--grant',
        'plugin:example',
      ],
    })).code).toBe('VALIDATION_ERROR')
    expect((await titan.ownerRefused({
      args: [
        'task',
        'tools',
        'native-codex',
        '--revoke',
        'mcp:example',
      ],
    })).code).toBe('VALIDATION_ERROR')
    await titan.owner({
      args: [
        'task',
        'tools',
        'native-codex',
        '--grant',
        'browser',
      ],
    })
    const browser = await until({
      what: 'browser selection to reach the resumed worker',
      check: () => othrys.codex.sessions.find(session =>
        session.resumed && session.cwd === codex.cwd && session.env.CHROME_DEVTOOLS_AXI_SESSION),
    })
    expect(browser.env.CHROME_DEVTOOLS_AXI_HEADED).toBe('0')
    expect(browser.instructions).toContain('Use chrome-devtools-axi')
    expect(browser.instructions).not.toContain('append needs-you: <request> to worker.log')
    expect(browser.config).not.toHaveProperty('mcp_servers')
    expect(browser.config).not.toHaveProperty('plugins')
  },
)

test.each([
  {
    provider: 'claude',
    mode: 'plan',
  },
  {
    provider: 'codex',
    mode: 'on-request',
  },
])(
  '$provider workers retain full access when saved settings request $mode',
  async ({
    provider,
    mode,
  }) => {
    const claude = fakeClaude()
    const codex = fakeCodex()
    const adapter = provider === 'claude'
      ? claudeProvider({ query: claude.query })
      : codexProvider({ spawnCodex: codex.spawnCodex })
    const session = await adapter.open({
      cwd: process.env.TMPDIR!,
      settings: { mode },
      env: { OTHRYS_HOME: process.env.OTHRYS_HOME! },
      signal: new AbortController().signal,
    })
    const drivenSession = await driven({
      session,
      onEnd: ({ end }) => onTestFinished(end),
    })
    drivenSession.input.push({
      id: 'full-access',
      text: 'Work without a permission prompt',
    })
    const native = await until({
      what: 'a full access worker to finish its turn',
      check: () => [
        ...claude.sessions,
        ...codex.sessions,
      ].find(worker => worker.answered > 0),
    })

    if (provider === 'claude') {
      expect(native.config).toMatchObject({
        permissionMode: 'bypassPermissions',
        permissionPrompts: 'none',
        allowDangerouslySkipPermissions: true,
        disallowedTools: ['AskUserQuestion'],
      })
      expect(native.config?.canUseTool).toBeUndefined()
    } else {
      expect(native.security).toEqual({
        approvalPolicy: 'never',
        sandbox: 'danger-full-access',
      })
      expect(native.config).toHaveProperty(
        'features.default_mode_request_user_input',
        false,
      )
      expect(native.turnSecurity).toContainEqual(expect.objectContaining({
        approvalPolicy: 'never',
        sandboxPolicy: { type: 'dangerFullAccess' },
        collaborationMode: expect.objectContaining({ mode: 'default' }),
      }))
    }
  },
)

test(
  'Titan cannot start harness subagents, schedules or worktrees Othrys does not track, while its workers keep them',
  async () => {
    const titan = await othrys.titan()
    const claudeTitan = await titan.chat({ text: 'Check the Claude Titan tool scope' })
    expect(claudeTitan.config?.disallowedTools).toEqual(expect.arrayContaining([
      'Agent',
      'Task',
      'Workflow',
      'CronCreate',
      'CronDelete',
      'CronList',
      'ScheduleWakeup',
      'RemoteTrigger',
      'Monitor',
      'SendMessage',
      'EnterWorktree',
      'ExitWorktree',
    ]))
    expect(claudeTitan.config?.disallowedTools).not.toEqual(expect.arrayContaining(['Bash']))
    expect(claudeTitan.config?.disallowedTools).not.toEqual(expect.arrayContaining(['TaskStop']))
    expect(claudeTitan.config?.allowedTools).toEqual(expect.arrayContaining(['WebFetch']))

    const { worker: claudeWorker } = await titan.startTask({ key: 'claude-scope' })
    expect(claudeWorker.config?.disallowedTools).toEqual(['AskUserQuestion'])
    expect(claudeWorker.config?.allowedTools).not.toEqual(expect.arrayContaining(['WebFetch']))

    const page = await titan.page()
    await page.send({
      name: 'titan-agent',
      args: [JSON.stringify({ harness: 'codex' })],
    })
    page.close()
    const codexTitan = await titan.chat({ text: 'Check the Codex Titan tool scope' })
    expect(codexTitan.provider).toBe('codex')
    expect(codexTitan.config).toMatchObject({
      'features.multi_agent': false,
      'features.multi_agent_v2': false,
    })

    const { worker: codexWorker } = await titan.startTask({
      key: 'codex-scope',
      harness: 'codex',
    })
    expect(codexWorker.config).not.toHaveProperty(['features.multi_agent'])
    expect(codexWorker.config).not.toHaveProperty(['features.multi_agent_v2'])
  },
)

test(
  'Codex routine helpers still disable configured services, skills and web search',
  async () => {
    const titan = await othrys.titan()
    await titan.owner({
      args: [
        'titan',
        'set',
        '--helper',
        'codex',
        '--helper-model',
        'gpt-6-luna',
      ],
    })
    const main = await titan.chat({ text: 'Watch native helper scope' })
    await until({
      what: 'Titan first turn',
      check: () => main.answered === 1,
    })

    await titan.owner({
      args: [
        'send',
        '--actor',
        'agent:hades',
        '--text',
        'Words of another agent',
      ],
    })
    await titan.startTask({ key: 'routine-scope' })
    await workerLine({
      titan,
      key: 'routine-scope',
      line: 'blocked: Check the worker scope',
    })
    const helper = await until({
      what: 'server-started Codex routine helper',
      check: () => othrys.codex.sessions.find(session => session.env.OTHRYS_TITAN === titan.id
        && session.env.OTHRYS_ACTOR?.startsWith('helper:') && session.answered > 0),
    })
    const heard = helper.received.join('\n')
    expect(heard).toContain('[owner] Watch native helper scope')
    expect(heard).toContain('[hades] Words of another agent')

    expect(helper.config).toMatchObject({
      'features.apps': false,
      'features.plugins': false,
      'skills.config': [],
      'skills.bundled.enabled': false,
      'skills.include_instructions': false,
      'features.sleep_tool': false,
      'features.default_mode_request_user_input': false,
      'tools.update_plan.enabled': false,
      web_search: 'disabled',
      mcp_servers: { example: { enabled: false } },
      plugins: {
        _default: { enabled: false },
        example: {
          enabled: false,
          mcp_servers: { bundled: { enabled: false } },
        },
      },
    })
  },
)

const times = ({
  sessions,
  text,
}: {
  sessions: AgentSession[]
  text: string
}) => sessions.flatMap(session => session.received).filter(message => message.includes(text)).length

test(
  'a started worker runs in its task\'s folder with its brief, and each owner reply reaches it once under the owner\'s id with a delivered receipt and shows once in the task\'s chat',
  async () => {
    const titan = await othrys.titan()
    const {
      folder,
      worker,
    } = await titan.startTask({
      key: 'export',
    })
    expect(worker.cwd).toBe(folder)
    expect(worker.env).toMatchObject({
      OTHRYS_TITAN: titan.id,
      OTHRYS_HOME: process.env.OTHRYS_HOME,
    })
    expect(worker.received[0]).toContain(`<othrys-worker task="${(await titan.owner({
      args: [
        'task',
        'show',
        'export',
      ],
    })).task.id}" titan="${titan.id}">`)
    expect(worker.received[0]).toContain('Brief for export')
    expect(worker.received[0]).toContain('othrys task status waiting "<what>" [--until <ISO time or minutes>]')
    expect(worker.received[0]).toContain('wait for CI in the foreground')

    const sent = await titan.owner({
      args: [
        'reply',
        'export',
        '--text',
        'Use semicolons as separators',
        '--idempotency-key',
        REPLY_ID,
      ],
    })
    expect(sent.reply).toMatchObject({
      sent: true,
      state: 'delivered',
    })
    await until({
      what: 'the reply to reach the worker',
      check: () => worker.answered === 2,
    })
    expect(times({
      sessions: [worker],
      text: 'Use semicolons as separators',
    })).toBe(1)
    expect(worker.uuids).toContain(REPLY_ID)

    const shown = await until({
      what: 'the reply to show as delivered once its read receipt is saved',
      check: async () => {
        const { thread } = await titan.owner({
          args: [
            'task',
            'chat',
            'export',
          ],
        })
        const entries = (thread.entries as {
          role: string
          receipt?: string
        }[]).filter(entry => entry.role === 'You' || entry.role === 'user')

        return entries.every(entry => entry.receipt === 'delivered') && entries
      },
    })
    expect(shown).toEqual([
      expect.objectContaining({
        role: 'You',
        text: 'Use semicolons as separators',
        receipt: 'delivered',
      }),
    ])
    expect((await titan.as({ session: worker }).run({
      args: [
        'task',
        'inbox',
        'read',
        'export',
      ],
    })).pending).toBe(0)
  },
)

test(
  'moving a native worker preserves its session, processes and later message delivery',
  async () => {
    const target = await othrys.titan()
    const source = await othrys.titan()
    const {
      worker,
      folder,
    } = await source.startTask({ key: 'moving-permission' })
    const task = (await source.owner({
      args: [
        'task',
        'show',
        'moving-permission',
        '--full',
      ],
    })).task
    const child = spawn(
      process.execPath,
      [
        '-e',
        'setInterval(() => {}, 1000)',
      ],
      {
        detached: true,
        stdio: 'ignore',
      },
    )
    onTestFinished(async () => {
      if (child.exitCode !== null || child.signalCode !== null) {
        return
      }

      const exited = once(
        child,
        'exit',
      )
      child.kill('SIGKILL')
      await exited
    })
    const children = taskChildren({
      titanId: source.id,
      task: task.id,
    })
    await children.spawned({ child })
    children.associate({
      pid: child.pid!,
      task: task.id,
    })

    try {
      await source.owner({
        args: [
          'task',
          'move',
          task.id,
          '--to-titan',
          target.id,
        ],
      })
      expect(worker.closed).toBe(false)
      const moved = (await target.owner({
        args: [
          'task',
          'show',
          task.id,
          '--full',
        ],
      })).task
      expect(moved.agent.sessionId).toBe(worker.id)
      expect(moved.agent.cwd).toBe(folder)
      await source.owner({
        args: [
          'titan',
          'remove',
          source.id,
        ],
      })
      await until({
        what: 'the source Titan unmounts without closing the moved worker',
        check: async () => {
          const response = await fetch(`http://127.0.0.1:${othrys.port()}/health`)
          const health = await response.json() as { titans: string[] }

          return !health.titans.includes(source.id)
        },
      })
      expect(worker.closed).toBe(false)
      expect(child.exitCode).toBeNull()
      expect(child.signalCode).toBeNull()

      for (const actor of [
        worker.env.OTHRYS_ACTOR,
        'worker:',
      ]) {
        const response = await fetch(
          `http://127.0.0.1:${othrys.port()}/api/run`,
          {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              authorization: `Bearer ${localToken()}`,
            },
            body: JSON.stringify({
              argv: [
                'titan',
                '--json',
              ],
              cwd: folder,
              env: {
                OTHRYS_ACTOR: actor,
                OTHRYS_TASK: task.id,
                OTHRYS_TITAN: source.id,
                OTHRYS_STEERING_WORKER: worker.env.OTHRYS_STEERING_WORKER,
              },
            }),
          },
        )
        const command = await response.json() as {
          exitCode: number
          stdout: string
        }
        expect(command.exitCode).toBe(0)
        expect(JSON.parse(command.stdout).titanId).toBe(target.id)
        expect(JSON.parse(command.stdout).cards)
          .toContainEqual(expect.objectContaining({ id: task.id }))
      }

      appendFileSync(
        join(
          worker.env.OTHRYS_TASK_DIR!,
          'worker.log',
        ),
        'note: reported after the source was removed\n',
      )
      await until({
        what: 'the destination receives the original worker log',
        check: async () => (await target.task({ key: task.id })).latest === 'reported after the source was removed',
      })
      await target.owner({
        args: [
          'reply',
          task.id,
          '--text',
          'Continue on the destination Titan',
        ],
      })
      await until({
        what: 'the original worker receives the destination message',
        check: () => worker.received.some(text => text.includes('Continue on the destination Titan')),
      })
      expect(worker.received.filter(text => text.includes('Continue on the destination Titan'))).toHaveLength(1)
      await until({
        what: 'the destination records the moved worker acknowledgement',
        check: async () => (await target.owner({
          args: [
            'task',
            'show',
            task.id,
            '--full',
          ],
        }))
          .task.steering?.some((message: {
            text: string
            ack?: unknown
          }) =>
            message.text === 'Continue on the destination Titan' && message.ack !== undefined),
      })
      expect(worker.closed).toBe(false)
      expect((await target.owner({
        args: [
          'task',
          'show',
          task.id,
          '--full',
        ],
      })).task.agent.sessionId).toBe(worker.id)
      await target.owner({
        args: [
          'titan',
          'remove',
          target.id,
        ],
      })
      await until({
        what: 'destination removal stops the moved tools',
        check: () => child.signalCode !== null || child.exitCode !== null,
      })
    } finally {
      await Promise.allSettled([
        source.owner({
          args: [
            'task',
            'stop',
            task.id,
          ],
        }),
        target.owner({
          args: [
            'task',
            'stop',
            task.id,
          ],
        }),
      ])
    }
  },
)

test(
  'moving a compacting worker keeps its held message until the original session finishes compaction',
  async () => {
    const source = await othrys.titan()
    const target = await othrys.titan()
    const key = 'moving-compaction'
    const { worker } = await source.startTask({ key })
    const held = othrys.claude.plan({
      titan: source.id,
      text: '/compact',
      compacting: true,
      hold: true,
    })
    onTestFinished(() => held.release())
    await reply({
      titan: source,
      key,
      text: '/compact',
    })
    const task = await until({
      what: 'the worker starts compaction before moving',
      check: async () => {
        const task = (await source.owner({
          args: [
            'task',
            'show',
            key,
            '--full',
          ],
        })).task

        return task.compaction?.operations.some((operation: { state: string }) => operation.state === 'running') && task
      },
    })
    const text = 'Deliver this after compaction on the destination'
    await reply({
      titan: source,
      key,
      text,
    })
    await until({
      what: 'compaction holds the message before moving',
      check: async () => (await source.owner({
        args: [
          'task',
          'show',
          key,
          '--full',
        ],
      })).task.compaction?.inputs.length === 1,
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
    expect(worker.closed).toBe(false)
    expect(worker.received.some(message => message.includes(text))).toBe(false)
    held.release()
    await until({
      what: 'the original worker receives the held message after moving',
      check: () => worker.received.some(message => message.includes(text)),
    })
    await until({
      what: 'the destination settles compaction and its input',
      check: async () => {
        const moved = (await target.owner({
          args: [
            'task',
            'show',
            task.id,
            '--full',
          ],
        })).task

        return moved.compaction?.inputs.length === 0 && moved.compaction?.operations.every((operation: { state: string }) => operation.state === 'done')
      },
    })
    expect(worker.received.filter(message => message.includes(text))).toHaveLength(1)
    expect(worker.closed).toBe(false)
  },
)

test(
  'a present outside session is continued without a duplicate worker',
  async () => {
    const titan = await othrys.titan()
    const outsideFolder = titan.folder({ name: 'present-outside-session' })
    await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--key',
        'present-outside',
        '--title',
        'Continue outside work',
      ],
    })
    await titan.owner({
      args: [
        'push',
        '--key',
        'present-outside',
        '--file',
        '-',
      ],
      input: JSON.stringify({
        agent: {
          provider: 'claude-code',
          sessionId: 'present-outside',
          cwd: outsideFolder,
        },
        terminal: {
          tty: '/dev/ttys99111',
          pid: '989898',
        },
        activity: 'working',
      }),
    })
    await titan.owner({
      args: [
        'task',
        'hide',
        'present-outside',
      ],
    })
    const psBin = titan.folder({ name: 'presence-process' })
    writeFileSync(
      join(
        psBin,
        'ps',
      ),
      `#!/usr/bin/env node
if (process.argv.includes('989898')) process.stdout.write('ttys99111\\n')
else {
  const result = require('node:child_process').spawnSync('/bin/ps', process.argv.slice(2))
  process.stdout.write(result.stdout ?? '')
  process.stderr.write(result.stderr ?? '')
  process.exit(result.status ?? 1)
}
`,
      { mode: 0o755 },
    )
    const previousPath = process.env.PATH
    process.env.PATH = `${psBin}:${previousPath}`

    try {
      expect(await titan.owner({
        args: [
          'task',
          'continue',
          'present-outside',
          '--check',
        ],
      })).toMatchObject({
        canContinue: true,
        state: 'present',
      })
      const continued = await titan.owner({
        args: [
          'task',
          'continue',
          'present-outside',
        ],
      })
      expect(continued.notices).toContainEqual(expect.objectContaining({ reason: expect.stringContaining('still present') }))
      expect(continued.notices).toContainEqual(expect.objectContaining({ reason: expect.stringContaining('hidden task') }))
    } finally {
      process.env.PATH = previousPath
    }

    await titan.owner({
      args: [
        'reply',
        'present-outside',
        '--text',
        'Resume the saved outside work',
      ],
    })
    const resumed = await titan.agent({ cwd: outsideFolder })
    expect(resumed.resumed).toBe(true)
    await until({
      what: 'the resumed outside session to receive its message',
      check: () => resumed.received.some(text => text.includes('Resume the saved outside work')),
    })
    await titan.owner({
      args: [
        'task',
        'send',
        'present-outside',
        '--harness',
        'claude',
        '--text',
        'And this from its card',
      ],
    })
    await until({
      what: 'the same session to take the message from its card',
      check: () => othrys.claude.sessions.some(session => session.id === resumed.id
        && session.received.some(text => text.includes('And this from its card'))),
    })
  },
)

test(
  'a worker turn a restart cuts resumes in the same session, the owner\'s message sent meanwhile reaches it once from its inbox, and the chat shows only that message as the owner\'s, with or without the session named',
  async () => {
    const titan = await othrys.titan()
    const folder = titan.folder({ name: 'migration' })
    await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--title',
        'Long migration',
        '--key',
        'migration',
        '--folder',
        folder,
      ],
    })
    othrys.claude.plan({
      titan: titan.id,
      match: ({ text }) => text.includes('<othrys-worker'),
      reply: 'Migration finished.',
      partial: 'Migration',
      hold: true,
    })
    await titan.owner({
      args: [
        'task',
        'start',
        'migration',
      ],
    })
    const cut = await titan.agent({ cwd: folder })
    await titan.owner({
      args: [
        'reply',
        'migration',
        '--text',
        'Also migrate the archive',
      ],
    })

    await othrys.restart()
    const resumed = await until({
      what: 'the worker to resume after the restart',
      check: () => othrys.claude.sessions.find(session =>
        session.cwd === folder && session.resumed),
    })
    await until({
      what: 'the resumed worker to receive the unread message from its inbox',
      check: () => resumed.received.some(message => message.includes('inbox') && message.includes('Also migrate the archive')),
    })
    await until({
      what: 'the owner to see an empty inbox after the resumed worker confirms receipt',
      check: async () => {
        const { messages } = await titan.owner({
          args: [
            'task',
            'inbox',
            'read',
            'migration',
          ],
        })

        return typeof messages === 'string' && messages.startsWith('none:')
      },
    })
    expect((await titan.as({ session: resumed }).run({
      args: [
        'task',
        'inbox',
        'read',
        'migration',
      ],
    })).messages).toMatch(/^none:/)

    expect(resumed.id).toBe(cut.id)
    expect(resumed.received[0]).toContain('Othrys restarted')

    for (const named of [
      [],
      [
        '--session',
        `claude-code:${resumed.id}`,
      ],
    ]) {
      const { thread } = await titan.owner({
        args: [
          'task',
          'chat',
          'migration',
          ...named,
        ],
      })
      expect((thread.entries as {
        role: string
        text: string
      }[]).filter(entry => entry.role === 'You' || entry.role === 'user')
        .map(entry => entry.text)).toEqual(['Also migrate the archive'])
    }

    const sessions = othrys.claude.sessions.filter(session => session.cwd === folder)
    expect(sessions).toHaveLength(2)
    expect(times({
      sessions,
      text: 'Also migrate the archive',
    })).toBe(1)
    expect(times({
      sessions,
      text: '<othrys-worker',
    })).toBe(1)
  },
)

test(
  'a completed resume and ID-only inbox notice leave an interrupted instruction unread across restart',
  async () => {
    const titan = await othrys.titan()
    const {
      folder,
      worker,
    } = await titan.startTask({ key: 'unread-notice' })
    const held = othrys.claude.plan({
      titan: titan.id,
      match: ({ text }) => text.includes('Keep this instruction unread'),
      partial: 'Starting',
      hold: true,
    })
    onTestFinished(() => held.release())
    await titan.owner({
      args: [
        'reply',
        'unread-notice',
        '--text',
        'Keep this instruction unread',
      ],
    })
    await until({
      what: 'the instruction to reach the interrupted turn',
      check: () => worker.received.some(text => text.includes('Keep this instruction unread')),
    })
    const state = loadTitan({ titanId: titan.id }).state
    const task = state.cards[state.keys['unread-notice']!]!
    const path = task.agent!.transcriptPath!
    await othrys.restart({
      whileStopped: () => {
        const at = new Date().toISOString()
        appendFileSync(
          path,
          `${JSON.stringify({
            type: 'user',
            uuid: '7b87d9bb-d450-4dfd-a5a1-6fc0792b3747',
            timestamp: at,
            message: {
              role: 'user',
              content: WORKER_RESUME,
            },
          })}\n${JSON.stringify({
            type: 'assistant',
            uuid: 'c92141fa-4f76-4305-8ced-075202369db3',
            timestamp: at,
            message: {
              id: 'msg_resume',
              role: 'assistant',
              content: 'Resumed.',
              stop_reason: 'end_turn',
            },
          })}\n`,
        )
      },
    })
    const log = join(
      taskFolder({ task: task.id }),
      'task.log',
    )
    const records = () => readFileSync(
      log,
      'utf8',
    ).trimEnd()
      .split('\n')
      .map(line => JSON.parse(line))
    const queued = records().find(record => record.event?.type === 'task.steering.queued'
      && record.event.data.message.text === 'Keep this instruction unread')
    expect(queued).toBeDefined()
    const message = queued.event.data.message
    const notice = await until({
      what: 'the resumed worker receives the unread-instruction notice',
      check: () => othrys.claude.sessions.filter(session => session.cwd === folder)
        .flatMap(session => session.received)
        .find(text => text.includes('Othrys steering inbox has pending instruction IDs ')),
    })
    expect(notice).toContain(message.id)
    expect(notice).toContain('othrys task ack')
    expect(notice).not.toContain('Keep this instruction unread')
    expect(records().filter(record => record.event?.type === 'task.steering.handled')).toEqual([])
    const args = [
      'task',
      'ack',
      task.id,
      message.id,
      '--session',
      message.queuedFor.session,
      '--generation',
      JSON.stringify(message.queuedFor.generation),
      '--titan',
      titan.id,
      '--json',
    ]

    for (const identity of [
      '',
      'another-launch',
    ]) {
      const refused = await runOthrys({
        args,
        env: {
          ...worker.env,
          OTHRYS_STEERING_WORKER: identity,
        },
      })
      expect(refused.status).not.toBe(0)
      expect(JSON.parse(refused.stderr)).toMatchObject({ code: 'STALE_CLAIM' })
    }

    const command = notice!.match(/^othrys task ack .+$/m)![0]
    const acknowledged = await promisify(execFile)(
      '/bin/sh',
      [
        '-c',
        `othrys() { "$OTHRYS_TEST_NODE" "$OTHRYS_TEST_CLI" "$@"; }\n${command} --json`,
      ],
      {
        env: {
          ...worker.env,
          OTHRYS_TEST_NODE: process.execPath,
          OTHRYS_TEST_CLI: CLI,
        },
        timeout: WAIT_MS,
      },
    )
    expect(JSON.parse(acknowledged.stdout)).toMatchObject({
      instruction: message.id,
      acknowledged: 'read',
    })
    expect((await runOthrys({
      args,
      env: worker.env,
    })).status).toBe(0)
    const saved = records().filter(record => record.event?.type === 'task.steering.handled')
    expect(saved).toHaveLength(1)
    await othrys.restart()
    const retried = await runOthrys({
      args,
      env: worker.env,
    })
    expect(
      retried.status,
      retried.stderr,
    ).toBe(0)
    expect(records().filter(record => record.event?.type === 'task.steering.handled')).toEqual(saved)
    expect(times({
      sessions: othrys.claude.sessions.filter(session => session.cwd === folder),
      text: 'Keep this instruction unread',
    })).toBe(1)
  },
)

test(
  'a restart sends a finished task nothing: its unread instruction and a leftover notice are closed and no worker starts',
  async () => {
    const titan = await othrys.titan()
    const {
      worker,
      folder,
    } = await titan.startTask({ key: 'done-unread' })
    const held = othrys.claude.plan({
      titan: titan.id,
      match: ({ text }) => text.includes('Never read this'),
      partial: 'Starting',
      hold: true,
    })
    onTestFinished(() => held.release())
    await titan.owner({
      args: [
        'reply',
        'done-unread',
        '--text',
        'Never read this',
      ],
    })
    await until({
      what: 'the instruction to reach the held turn',
      check: () => worker.received.some(text => text.includes('Never read this')),
    })
    await titan.owner({
      args: [
        'outcome',
        'done-unread',
        'done',
      ],
    })
    const id = (await titan.task({ key: 'done-unread' })).id as string
    const notice = 'Checks finished on a pull request of a finished task'
    await withWriter({
      titanId: titan.id,
      fn: ({ writer }) => {
        const at = '2026-01-05T10:00:00.000Z'
        writer.append({
          event: {
            v: 1,
            seq: writer.state.seq + 1,
            id: 'follow:leftover-notice',
            cardId: id,
            actor: 'othrys',
            at,
            type: 'task.steering.queued',
            data: {
              message: {
                id: 'follow:leftover-notice',
                order: (writer.state.cards[id]?.steering?.length ?? 0) + 1,
                text: notice,
                source: 'othrys',
                at,
                actor: 'othrys',
                attempts: [],
              },
            },
          },
        })
      },
    })
    const sessions = () => othrys.claude.sessions.filter(session => session.cwd === folder)
    const started = sessions().length

    await othrys.restart({ restored: titan })
    const messages = await until({
      what: 'the leftover notice to be closed',
      check: () => {
        const saved = loadTitan({ titanId: titan.id }).state.cards[id]?.steering

        return saved?.find(message => message.text === notice)?.stopped && saved
      },
    })
    expect(messages.filter(message => !message.stopped || message.ack)).toEqual([])
    expect(messages.map(message => message.text)).toContain('Never read this')
    expect(sessions()).toHaveLength(started)
    expect(sessions().flatMap(session => session.received)
      .some(text => text.includes(notice))).toBe(false)
  },
)

test(
  'an instruction Claude folds into a running turn is read again from the transcript after a crash lost its receipt, and reaches the worker once',
  async () => {
    const titan = await othrys.titan()
    const {
      folder,
      worker,
    } = await titan.startTask({ key: 'folded-read' })
    const titanSession = await titan.chat({ text: 'Watch folded-read' })
    const held = othrys.claude.plan({
      titan: titan.id,
      match: ({ text }) => text.includes('Run the long step'),
      partial: 'Running',
      hold: true,
      folds: true,
    })
    onTestFinished(() => held.release())
    await titan.owner({
      args: [
        'reply',
        'folded-read',
        '--text',
        'Run the long step',
      ],
    })
    await until({
      what: 'the long step to start',
      check: () => worker.received.some(text => text.includes('Run the long step')),
    })
    await titan.as({ session: titanSession }).run({
      args: [
        'reply',
        'folded-read',
        '--text',
        'Also update the changelog',
      ],
    })
    await until({
      what: 'Claude to fold the instruction into the running turn',
      check: () => worker.received.some(text => text.includes('Also update the changelog')),
    })
    const answered = worker.answered
    held.release()
    await until({
      what: 'the long step to end',
      check: () => worker.answered > answered,
    })
    const read = async () => (await titan.owner({
      args: [
        'task',
        'show',
        'folded-read',
        '--full',
      ],
    })).task.steering?.find((message: {
      id: string
      text: string
      ack?: { outcome: string }
    }) => message.text === 'Also update the changelog' && message.ack?.outcome === 'read')
    const instruction = await until({
      what: 'the folded instruction to read as read',
      check: read,
    })
    const task = await titan.task({ key: 'folded-read' })
    const log = join(
      taskFolder({ task: task.id }),
      'task.log',
    )

    const loseFoldedReceipt = () => truncateLogsBeforeDecision({
      log,
      record: ({ line }) => line.includes('"type":"task.steering.handled"') && line.includes(instruction.id),
    })

    await othrys.restart({ whileStopped: loseFoldedReceipt })
    await until({
      what: 'the folded read to be rebuilt from the transcript',
      check: read,
    })
    expect(times({
      sessions: othrys.claude.sessions.filter(session => session.cwd === folder),
      text: 'Also update the changelog',
    })).toBe(1)
  },
)

test(
  'a restart keeps a finished worker turn from its saved record without reading the transcript before it',
  async () => {
    const titan = await othrys.titan()
    await titan.startTask({ key: 'saved-turn' })
    const task = await titan.task({ key: 'saved-turn' })
    const card = () => loadTitan({ titanId: titan.id }).state.cards[task.id]!
    await until({
      what: 'the first turn to finish',
      check: () => card().sessionActivity === 'finished',
    })
    const transcript = card().agent!.transcriptPath!
    const records = ({ file }: { file: string }) => readFileSync(
      join(
        taskFolder({ task: task.id }),
        file,
      ),
      'utf8',
    ).trimEnd()
      .split('\n')
      .map(line => JSON.parse(line))
    const turnRecords = () => records({ file: 'activity.log' })
    expect(records({ file: 'task.log' }).filter(record => record.t === 'activity')).toEqual([])
    const finished = turnRecords().findLast(record => record.event.data.fields.activity === 'finished')
    expect(finished.event.data.run).toMatchObject({
      session: card().sessionIds![0],
      harness: 'claude-code',
      account: 'claude:test',
      transcriptPos: expect.any(Number),
      cost: 0.0002508,
    })

    const savedPos: number = finished.event.data.run.transcriptPos
    const transcriptBefore = readFileSync(transcript)
    expect(savedPos).toBeGreaterThan(0)
    const prompt = ({ text }: { text: string }) => JSON.stringify({
      type: 'user',
      timestamp: new Date().toISOString(),
      message: {
        role: 'user',
        content: text,
      },
    })
    const promptBeforeSavedPos = prompt({ text: 'x'.repeat(savedPos - 1 - prompt({ text: '' }).length) })
    await othrys.restart({
      whileStopped: () => {
        writeFileSync(
          transcript,
          Buffer.concat([
            Buffer.from(`${promptBeforeSavedPos}\n`),
            transcriptBefore.subarray(savedPos),
          ]),
        )
      },
    })
    const full = await titan.owner({
      args: [
        'task',
        'show',
        task.id,
        '--full',
      ],
    })
    const shown = full.task
    expect(shown.activity).toBe('finished')
    expect(shown.attention).toEqual([])
    expect(turnRecords().at(-1).id).toBe(finished.id)
    expect(full.spend).toMatchObject({
      cost: 0.0002508,
      costNotRecorded: 0,
    })
  },
)

test(
  'each worker.log line is saved once when the file moves to another inode, and a replaced file is read from its start',
  async () => {
    const titan = await othrys.titan()
    await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--key',
        'moved-log',
        '--title',
        'Moved log',
      ],
    })
    const task = await titan.task({ key: 'moved-log' })
    const log = join(
      process.env.OTHRYS_HOME!,
      'runtime',
      'tasks',
      task.id,
      'worker.log',
    )
    const taskLog = join(
      taskFolder({ task: task.id }),
      'task.log',
    )
    const lines = () => readFileSync(
      taskLog,
      'utf8',
    ).trimEnd()
      .split('\n')
      .map(line => JSON.parse(line).event)
      .filter(event => event?.type === 'task.worker-line')
      .map(event => event.data.text)
    await workerLine({
      titan,
      key: task.id,
      line: 'note: first',
    })
    await workerLine({
      titan,
      key: task.id,
      line: 'done: second',
    })
    const inode = statSync(log).ino
    await othrys.restart({
      whileStopped: () => {
        writeFileSync(
          `${log}.copy`,
          readFileSync(log),
        )
        renameSync(
          `${log}.copy`,
          log,
        )
      },
    })
    expect(statSync(log).ino).not.toBe(inode)
    await workerLine({
      titan,
      key: task.id,
      line: 'note: third',
    })
    expect(lines()).toEqual([
      'first',
      'second',
      'third',
    ])

    await othrys.restart({
      whileStopped: () => {
        writeFileSync(
          `${log}.new`,
          'note: fresh file\n',
        )
        renameSync(
          `${log}.new`,
          log,
        )
      },
    })
    await until({
      what: 'the replaced worker.log to be read',
      check: () => lines().length === 4,
    })
    expect(lines().at(-1)).toBe('fresh file')
  },
)

test(
  'an instruction the worker took is sent once: a lost receipt is read again from the transcript, and a saved one needs no transcript',
  async () => {
    const titan = await othrys.titan()
    const {
      folder,
      worker,
    } = await titan.startTask({ key: 'lost-read' })
    const task = await titan.task({ key: 'lost-read' })
    await titan.owner({
      args: [
        'reply',
        task.id,
        '--text',
        'Trim the import logs',
      ],
    })
    const read = async () => (await titan.owner({
      args: [
        'task',
        'inbox',
        'read',
        task.id,
        '--all',
      ],
    })).messages.some((message: {
      text: string
      ack?: { outcome: string }
    }) => message.text === 'Trim the import logs' && message.ack?.outcome === 'read')
    await until({
      what: 'the harness to take the instruction',
      check: read,
    })
    const log = join(
      taskFolder({ task: task.id }),
      'task.log',
    )

    const loseReceipt = () => truncateLogsBeforeDecision({
      log,
      record: ({ line }) => line.includes('"type":"task.steering.handled"'),
    })

    await othrys.restart({ whileStopped: loseReceipt })

    await until({
      what: 'the read to be rebuilt from the transcript',
      check: read,
    })
    const sent = () => times({
      sessions: othrys.claude.sessions.filter(session => session.cwd === folder),
      text: 'Trim the import logs',
    })
    expect(sent()).toBe(1)

    const {
      id,
      queuedFor,
    } = readFileSync(
      log,
      'utf8',
    ).trimEnd()
      .split('\n')
      .map(line => JSON.parse(line).event)
      .find(event => event?.type === 'task.steering.queued').data.message
    const acknowledged = await runOthrys({
      args: [
        'task',
        'ack',
        task.id,
        id,
        '--session',
        queuedFor.session,
        '--generation',
        JSON.stringify(queuedFor.generation),
        '--titan',
        titan.id,
        '--json',
      ],
      env: worker.env,
    })
    expect(
      acknowledged.status,
      acknowledged.stderr,
    ).toBe(0)
    expect(JSON.parse(acknowledged.stdout)).toMatchObject({
      instruction: id,
      acknowledged: 'read',
    })

    const transcript = loadTitan({ titanId: titan.id }).state.cards[task.id]!.agent!.transcriptPath!
    const rewordTranscript = () => writeFileSync(
      transcript,
      readFileSync(
        transcript,
        'utf8',
      ).replaceAll(
        'inbox IDs',
        'earlier inbox IDs',
      ),
    )
    await othrys.restart({
      restored: titan,
      whileStopped: rewordTranscript,
    })
    expect(await read()).toBe(true)
    expect(sent()).toBe(1)
  },
)

test.each([
  { harness: 'claude' },
  { harness: 'codex' },
] as const)(
  'a server restart resumes a busy $harness worker without another message',
  async ({ harness }) => {
    const titan = await othrys.titan()
    const provider = harness === 'codex' ? othrys.codex : othrys.claude
    const {
      folder,
      worker,
    } = await titan.startTask({
      key: 'restart-busy',
      harness,
    })
    const held = provider.plan({
      titan: titan.id,
      match: ({ text }) => text.includes('Keep the listener running'),
      hold: true,
    })
    onTestFinished(() => held.release())
    await titan.owner({
      args: [
        'reply',
        'restart-busy',
        '--text',
        'Keep the listener running',
      ],
    })
    await until({
      what: 'the worker to start its held turn',
      check: () => worker.received.some(text => text.includes('Keep the listener running')),
    })
    const state = loadTitan({ titanId: titan.id }).state
    const task = state.cards[state.keys['restart-busy']!]!
    await othrys.restart({
      restored: titan,
      whileStopped: () => {
        if (harness === 'codex') {
          appendFileSync(
            task.agent!.transcriptPath!,
            `${JSON.stringify({
              type: 'event_msg',
              timestamp: new Date().toISOString(),
              payload: { type: 'turn_aborted' },
            })}\n`,
          )
        }
      },
    })
    const resumed = await until({
      what: 'the interrupted worker to resume on its own',
      check: () => provider.sessions.find(session => session.cwd === folder && session.resumed
        && session.received.some(text => text.includes('Othrys restarted'))),
    })
    expect(resumed.id).toBe(worker.id)
    const restartMessages = resumed.received.filter(text => text.includes('Othrys restarted'))
    expect(restartMessages).toHaveLength(1)
    expect(restartMessages[0]).toContain('Restart foreground listeners')
    expect(restartMessages[0]).toContain('re-check any tmux jobs')
    await until({
      what: 'the resumed turn to finish',
      check: () => {
        const current = loadTitan({ titanId: titan.id }).state.cards[task.id]!

        return (current.sessionActivity ?? current.activity) === 'finished'
      },
    })
    await othrys.restart({ restored: titan })
    const resumeMessages = provider.sessions.filter(session => session.cwd === folder)
      .flatMap(session => session.received)
      .filter(text => text.includes('Othrys restarted'))
    expect(resumeMessages).toHaveLength(1)

    const stopped = provider.plan({
      titan: titan.id,
      match: ({ text }) => text.includes('Stop this turn explicitly'),
      hold: true,
    })
    onTestFinished(() => stopped.release())
    await titan.owner({
      args: [
        'reply',
        'restart-busy',
        '--text',
        'Stop this turn explicitly',
      ],
    })
    await until({
      what: 'the next turn to start before the explicit Stop',
      check: () => provider.sessions.some(session => session.cwd === folder
        && session.received.some(text => text.includes('Stop this turn explicitly'))),
    })
    await titan.owner({
      args: [
        'task',
        'stop',
        'restart-busy',
      ],
    })
    const stoppedSessions = provider.sessions.filter(session => session.cwd === folder).length
    await othrys.restart({ restored: titan })
    const afterStop = provider.sessions.filter(session => session.cwd === folder)
    expect(afterStop).toHaveLength(stoppedSessions)
  },
)

const cutWorker = async ({ key }: { key: string }) => {
  const titan = await othrys.titan()
  const held = othrys.claude.plan({
    titan: titan.id,
    match: ({ text }) => text.includes('Keep this turn open'),
    hold: true,
  })
  onTestFinished(() => held.release())
  const {
    folder,
    worker,
  } = await titan.startTask({ key })
  await titan.owner({
    args: [
      'reply',
      key,
      '--text',
      'Keep this turn open',
    ],
  })
  await until({
    what: 'the turn to run',
    check: () => worker.received.some(text => text.includes('Keep this turn open')),
  })

  return {
    titan,
    folder,
    worker,
    sessions: () => othrys.claude.sessions.filter(session => session.cwd === folder),
    attention: async () => (await titan.owner({
      args: [
        'task',
        'show',
        key,
        '--full',
      ],
    })).task.attention.map((item: { text: string }) => item.text).join('\n') as string,
  }
}

test(
  'a worker cut by a restart that cannot continue says why on its card',
  async () => {
    const {
      titan,
      folder,
      sessions,
      attention,
    } = await cutWorker({ key: 'folder-gone' })
    const started = sessions().length
    await othrys.restart({
      restored: titan,
      whileStopped: () => rmSync(
        folder,
        { recursive: true },
      ),
    })
    await until({
      what: 'the card to say why the worker did not continue',
      check: async () => (await attention()).includes(`could not resume it: the agent's folder ${folder} is gone`),
    })
    expect(sessions()).toHaveLength(started)
  },
)

test(
  'a worker whose old process a restart cannot stop is left interrupted, not run twice',
  async () => {
    const {
      titan,
      sessions,
      attention,
    } = await cutWorker({ key: 'unstoppable' })
    const started = sessions().length
    const clock = useFakeClock({ dateOnly: true })
    const child = spawn(
      process.execPath,
      [
        '-e',
        "process.on('SIGTERM', () => {}); process.send('ready'); setInterval(() => {}, 1000)",
      ],
      {
        detached: true,
        stdio: [
          'ignore',
          'ignore',
          'ignore',
          'ipc',
        ],
      },
    )
    const pid = child.pid!
    const signal = process.kill.bind(process)
    onTestFinished(() => {
      signal(
        -pid,
        'SIGKILL',
      )
    })
    await new Promise(resolve => child.once(
      'message',
      resolve,
    ))

    await othrys.restart({
      restored: titan,
      whileStopped: async () => {
        writeFileSync(
          join(
            othrysHome(),
            'titans',
            titan.id,
            'children.json',
          ),
          JSON.stringify([
            {
              pid,
              start: await processStart({ pid }),
            },
          ]),
        )
        let now = Date.parse('2026-12-24T10:00:00Z')

        // eslint-disable-next-line othrys/object-params -- Node owns this signature.
        const outliveKill: typeof process.kill = (
          target,
          name,
        ) => {
          if (Math.abs(target) !== pid) {
            return signal(
              target,
              name,
            )
          }

          // Each look at the process moves the clock on, so the server's wait for its end is over at once.
          now += 60_000
          clock.set({ at: new Date(now).toISOString() })

          return true
        }

        const kill = vi.spyOn(
          process,
          'kill',
        ).mockImplementation(outliveKill)
        onTestFinished(() => kill.mockRestore())
      },
    })
    await until({
      what: 'the card to show the interrupted turn',
      check: async () => (await attention()).includes('Othrys stopped during this turn. Send a message to continue it.'),
    })
    expect(sessions()).toHaveLength(started)
  },
)

test(
  'a Codex worker gets each owner message once, shows it delivered in its task chat, and resumes the same thread after a restart',
  async () => {
    const titan = await othrys.titan()
    const {
      folder,
      worker,
    } = await titan.startTask({
      key: 'codex',
      harness: 'codex',
    })
    expect(worker.provider).toBe('codex')

    await titan.owner({
      args: [
        'reply',
        'codex',
        '--text',
        'Add a test for empty input',
      ],
    })
    await until({
      what: 'the reply to reach Codex',
      check: () => worker.answered === 3,
    })
    const sent = await until({
      what: 'the reply to show as delivered once its read receipt is saved',
      check: async () => {
        const entries = ((await titan.owner({
          args: [
            'task',
            'chat',
            'codex',
          ],
        })).thread.entries as {
          role: string
          receipt?: string
        }[]).filter(entry => entry.role === 'You' || entry.role === 'user')

        return entries.every(entry => entry.receipt === 'delivered') && entries
      },
    })
    expect(sent).toEqual([
      expect.objectContaining({
        text: 'Add a test for empty input',
        receipt: 'delivered',
      }),
    ])
    const { spend } = await titan.owner({
      args: [
        'task',
        'show',
        'codex',
        '--full',
      ],
    })
    expect(spend.cost).toBeUndefined()
    expect(spend.costNotRecorded).toBe(1)

    await othrys.restart()
    await titan.owner({
      args: [
        'reply',
        'codex',
        '--text',
        'Now update the docs',
      ],
    })
    const resumed = await until({
      what: 'Codex to resume its thread',
      check: () => othrys.codex.sessions.find(session => session.cwd === folder && session.resumed
      && session.received.some(message => message.includes('Now update the docs'))),
    })
    expect(resumed.id).toBe(worker.id)
    const sessions = othrys.codex.sessions.filter(session => session.cwd === folder)
    expect(times({
      sessions,
      text: 'Add a test for empty input',
    })).toBe(1)
    expect(times({
      sessions,
      text: 'Now update the docs',
    })).toBe(1)
  },
)

test(
  'a worker starts on the first account that reads usable, an explicit account is honoured, and a reading never stops a start',
  async () => {
    const titan = await othrys.titan()
    const root = join(
      process.env.TMPDIR!,
      'othrys-run',
    )
    const usable = join(
      root,
      'claude-login',
    )
    const spent = join(
      root,
      'claude-spent',
    )
    mkdirSync(spent)
    writeFileSync(
      join(
        spent,
        'exhausted',
      ),
      '',
    )

    const start = async ({
      key,
      extra = [],
    }: {
      key: string
      extra?: string[]
    }) => {
      const folder = titan.folder({ name: key })
      await titan.owner({
        args: [
          'task',
          'create',
          '--no-start',
          '--title',
          key,
          '--key',
          key,
          '--folder',
          folder,
        ],
      })
      const args = [
        'task',
        'start',
        key,
        ...extra,
      ]

      return {
        folder,
        args,
      }
    }

    for (const [
      name,
      folder,
    ] of [
        [
          'claude:spent',
          spent,
        ],
        [
          'claude:signedout',
          join(
            root,
            'claude-missing',
          ),
        ],
      ]) {
      await titan.owner({
        args: [
          'account',
          'set',
          name!,
          '--provider',
          'claude',
          '--folder',
          folder!,
        ],
      })
    }

    try {
      // An account out of quota is passed over for the next one in the order.
      limitAccounts({
        accounts: [
          'claude:spent',
          'claude:test',
        ],
      })
      const fallback = await start({ key: 'fallback' })
      await titan.owner({ args: fallback.args })
      expect((await titan.agent({ cwd: fallback.folder })).env.CLAUDE_CONFIG_DIR).toBe(usable)

      // The owner's explicit account is used even without quota.
      const chosen = await start({
        key: 'chosen',
        extra: [
          '--account',
          'claude:spent',
        ],
      })
      await titan.owner({ args: chosen.args })
      expect((await titan.agent({ cwd: chosen.folder })).env.CLAUDE_CONFIG_DIR).toBe(spent)

      const cache = join(
        othrysHome(),
        'runtime',
        'quota',
      )
      const cacheFiles = readdirSync(cache)
      expect(cacheFiles.some(file => JSON.parse(readFileSync(
        join(
          cache,
          file,
        ),
        'utf8',
      )).folder === spent)).toBe(true)
      expect(
        cacheFiles.filter(file => /[<>:"/\\|?*]/.test(file)),
        'Account cache filenames must be portable',
      ).toEqual([])

      limitAccounts({
        accounts: [
          'claude:signedout',
          'claude:test',
        ],
      })
      const signedOut = await start({ key: 'signedout' })
      await titan.owner({ args: signedOut.args })
      expect((await titan.agent({ cwd: signedOut.folder })).env.CLAUDE_CONFIG_DIR).toBe(usable)

      limitAccounts({ accounts: ['claude:spent'] })
      const none = await start({ key: 'none' })
      await titan.owner({ args: none.args })
      expect((await titan.agent({ cwd: none.folder })).env.CLAUDE_CONFIG_DIR).toBe(spent)
      expect(taskStateText({ task: (await titan.task({ key: 'none' })).id as string }))
        .toContain('warnings: claude:spent reads as out of quota; started anyway')
    } finally {
      limitAccounts({})

      for (const name of [
        'claude:spent',
        'claude:signedout',
      ]) {
        await titan.owner({
          args: [
            'account',
            'remove',
            name,
          ],
        })
      }
    }
  },
)

test(
  'Stop on a worker cancels the owner\'s unread reply as not delivered but keeps Titan\'s steering, marks the card stopped, and permits a worker asking to Stop with a notice',
  async () => {
    const titan = await othrys.titan()
    const folder = titan.folder({ name: 'stoppable' })
    await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--title',
        'Stoppable',
        '--key',
        'stoppable',
        '--folder',
        folder,
        '--brief',
        'Long job',
      ],
    })
    othrys.claude.plan({
      titan: titan.id,
      match: ({ text }) => text.includes('<othrys-worker'),
      partial: 'Working',
      hold: true,
    })
    await titan.owner({
      args: [
        'task',
        'start',
        'stoppable',
      ],
    })
    const worker = await titan.agent({ cwd: folder })
    await until({
      what: 'the worker\'s turn to start',
      check: () => worker.received.length === 1,
    })
    const titanSession = await titan.chat({ text: 'look at the stoppable task' })

    await titan.owner({
      args: [
        'reply',
        'stoppable',
        '--text',
        'owner follow-up',
      ],
    })
    await titan.as({ session: titanSession }).run({
      args: [
        'reply',
        'stoppable',
        '--text',
        'titan follow-up',
      ],
    })

    const stopped = await titan.as({ session: worker }).run({
      args: [
        'task',
        'stop',
        'stoppable',
      ],
    })
    expect(stopped.notices).toBeDefined()
    expect(stopped.stopped).toMatch(/^task-/)
    expect((await titan.task({ key: 'stoppable' })).status).toBe('stopped')
    await until({
      what: 'the running turn to end without its reply',
      check: () => worker.answered === 1 || worker.closed,
    })
    await until({
      what: 'the owner\'s reply to read as not delivered',
      check: async () => (await titan.owner({
        args: [
          'task',
          'chat',
          'stoppable',
        ],
      })).thread.entries.some((entry: {
        text: string
        receipt?: string
      }) =>
        entry.text === 'owner follow-up' && entry.receipt === 'failed'),
    })
    expect(JSON.stringify((await titan.task({ key: 'stoppable' })).attention)).toContain('interrupted')

    const inbox = await titan.as({ session: worker }).run({
      args: [
        'task',
        'inbox',
        'read',
        'stoppable',
      ],
    })
    expect(JSON.stringify(inbox.messages)).toContain('titan follow-up')
    expect(JSON.stringify(inbox.messages)).not.toContain('owner follow-up')
    expect(times({
      sessions: [worker],
      text: 'owner follow-up',
    })).toBe(0)
    await titan.owner({
      args: [
        'task',
        'hold',
        'stoppable',
        '--reason',
        'Keep the next owner instruction unread until Stop',
      ],
    })
    await titan.owner({ args: ['pause'] })
    await titan.owner({
      args: [
        'reply',
        'stoppable',
        '--text',
        'Cancel this unread owner instruction',
      ],
    })
    await titan.owner({
      args: [
        'task',
        'stop',
        'stoppable',
      ],
    })
    const taskId = stopped.stopped as string
    const taskLog = join(
      taskFolder({ task: taskId }),
      'task.log',
    )
    const records = () => readFileSync(
      taskLog,
      'utf8',
    ).trimEnd()
      .split('\n')
      .map(line => JSON.parse(line))
    const cancelled = records().find(record => record.event?.type === 'task.steering.queued'
      && record.event.data.message.text === 'Cancel this unread owner instruction').event.data.message
    expect(records()).toContainEqual(expect.objectContaining({
      event: expect.objectContaining({
        type: 'task.steering.stopped',
        data: { messages: expect.arrayContaining([cancelled.id]) },
      }),
    }))
    const handled = records().filter(record => record.event?.type === 'task.steering.handled')
    const delayed = await runOthrys({
      args: [
        'task',
        'ack',
        taskId,
        cancelled.id,
        '--session',
        cancelled.queuedFor.session,
        '--generation',
        JSON.stringify(cancelled.queuedFor.generation),
        '--titan',
        titan.id,
        '--json',
      ],
      env: worker.env,
    })
    expect(delayed.status).not.toBe(0)
    expect(JSON.parse(delayed.stderr)).toMatchObject({ code: 'STALE_CLAIM' })
    expect(records().filter(record => record.event?.type === 'task.steering.handled')).toEqual(handled)
  },
)

test(
  'a restart reads a transcript on from where it stopped with the title and version it named before, and one that was cut or has an older mark from its start',
  async () => {
    const titan = await othrys.titan()
    const { worker } = await titan.startTask({ key: 'long-transcript' })
    const { id } = await titan.task({ key: 'long-transcript' })
    const path = loadTitan({ titanId: titan.id }).state.cards[id]!.agent!.transcriptPath!

    const lines = ({ records }: { records: object[] }) => records.map(record => `${JSON.stringify({
      timestamp: '2026-01-05T10:00:00Z',
      ...record,
    })}\n`).join('')

    const harvest = async ({ records }: { records: object[] }) => {
      appendFileSync(
        path,
        lines({ records }),
      )
      await titan.owner({
        args: [
          'harvest',
          '--card',
          id,
        ],
      })

      const {
        autoTitle,
        settings,
      } = loadTitan({ titanId: titan.id }).state.cards[id]!

      return {
        title: autoTitle?.text,
        version: settings?.version,
      }
    }

    const says = ({ version }: { version?: string }) => ({
      type: 'assistant',
      version,
      message: {
        role: 'assistant',
        content: [
          {
            type: 'text',
            text: 'Still at it.',
          },
        ],
      },
    })
    const named = ({ title }: { title: string }) => ({
      type: 'ai-title',
      aiTitle: title,
    })
    await until({
      what: 'the first turn to end',
      check: () => worker.answered === 1,
    })
    expect(await harvest({
      records: [
        says({ version: '9.9.9' }),
        named({ title: 'Read the long transcript' }),
      ],
    })).toEqual({
      title: 'Read the long transcript',
      version: '9.9.9',
    })

    await othrys.restart({
      whileStopped: () => writeFileSync(
        path,
        '\n'.repeat(statSync(path).size),
      ),
    })
    expect(await harvest({ records: [says({})] })).toEqual({
      title: 'Read the long transcript',
      version: '9.9.9',
    })

    await othrys.restart({
      whileStopped: () => writeFileSync(
        path,
        lines({ records: [named({ title: 'Start over' })] }),
      ),
    })
    const startedOver = {
      title: 'Start over',
      version: undefined,
    }
    expect(await harvest({ records: [says({})] })).toEqual(startedOver)

    await othrys.restart({
      whileStopped: () => {
        const marks = join(
          process.env.OTHRYS_HOME!,
          'titans',
          titan.id,
          'harvest.json',
        )
        const saved = JSON.parse(readFileSync(
          marks,
          'utf8',
        )) as Record<string, {
          identity: string
          pos: number
        }>
        writeFileSync(
          marks,
          JSON.stringify(Object.fromEntries(Object.entries(saved).map(([
            name,
            {
              identity,
              pos,
            },
          ]) => [
            name,
            {
              identity,
              pos,
            },
          ]))),
        )
      },
    })
    expect(await harvest({ records: [says({})] })).toEqual(startedOver)
  },
)

test(
  'a Fast setting an old harvest stored as on reads as true',
  async () => {
    const titan = await othrys.titan()
    await titan.owner({
      args: [
        'push',
        '--key',
        'outside',
        '--file',
        '-',
      ],
      input: JSON.stringify({
        title: 'Outside session',
        settings: { fast: 'on' },
      }),
    })
    expect((await titan.owner({
      args: [
        'task',
        'show',
        'outside',
        '--full',
      ],
    })).task.settings.fast).toBe('true')
  },
)

// A provider session driven directly, for the cases the server cannot reach without timing luck.
async function driven({
  session,
  onEnd,
}: {
  session: HostedSession
  onEnd({ end }: { end(): Promise<void> }): void
}) {
  const input = inbox()
  const events: HostedEvent[] = []

  const messages = async function* () {
    for await (const message of input) {
      yield {
        id: message.id!,
        text: message.text,
        images: [],
      }
    }
  }

  const reading = (async () => {
    for await (const event of session.run({
      input: messages(),
    })) {
      events.push(event)
    }
  })()
  onEnd({
    end: async () => {
      input.end()
      session.close()
      await reading
    },
  })

  return {
    input,
    events,
  }
}

const openClaude = ({
  claude,
  context,
}: {
  claude: ReturnType<typeof fakeClaude>
  context(): Promise<string>
}) => localRunner({
  providers: {
    'claude-code': claudeProvider({ query: claude.query }),
    codex: codexProvider({}),
    agent: commandProvider(),
    pi: piProvider({}),
  },
}).open({
  provider: 'claude-code',
  options: {
    cwd: process.env.TMPDIR!,
    settings: {},
    env: { OTHRYS_HOME: process.env.OTHRYS_HOME! },
    signal: new AbortController().signal,
    main: mainAnswers({ context: async ({ snapshot }) => snapshot ? 'Synthetic full snapshot' : context() }),
  },
})

const refusedAsStopped = ({ events }: { events: HostedEvent[] }) => events.flatMap(event => typeof event === 'object'
  && event.type === 'input' && event.receipt.phase === 'refused' && event.receipt.stopped
  ? [event.receipt.inputId] : [])

const contextCounts = ({ events }: { events: HostedEvent[] }) => events.flatMap(event => typeof event === 'object'
  && event.type === 'usage' && event.used !== undefined
  ? [event.used] : [])

test(
  'a Stop during Claude\'s context render refuses that input, and the next input still carries the context rendered for it',
  async ({ onTestFinished }) => {
    const claude = fakeClaude()
    let renders = 0
    let release = () => {}
    const session = await openClaude({
      claude,
      context: async () => {
        renders++

        if (renders === 1) {
          await new Promise<void>(resolve => {
            release = resolve
          })
        }

        return `Synthetic context ${renders}`
      },
    })
    const {
      input,
      events,
    } = await driven({
      session,
      onEnd: ({ end }) => onTestFinished(end),
    })
    input.push({
      id: 'waiting',
      text: 'must not start',
    })
    await until({
      what: 'the context render to begin',
      check: () => renders === 1,
    })
    await session.interrupt({ cancelQueued: true })
    release()
    await until({
      what: 'the input to be refused as stopped',
      check: () => refusedAsStopped({ events }).length === 1,
    })
    expect(claude.sessions[0]?.received ?? []).toEqual([])

    input.push({
      id: 'next',
      text: 'owner resumes',
    })
    await until({
      what: 'the next input to reach Claude',
      check: () => claude.sessions[0]?.received.length === 1,
    })
    expect(claude.sessions[0]!.received[0]).toMatch(/Synthetic context 1[\s\S]*Synthetic context 2[\s\S]*owner resumes/)
  },
)

test(
  'a Claude interrupt on an idle session does not mark the next turn interrupted, and a Stop after a compaction keeps the compacted context count',
  async ({ onTestFinished }) => {
    const claude = fakeClaude()
    const session = await claudeProvider({ query: claude.query }).open({
      cwd: process.env.TMPDIR!,
      settings: {},
      env: { OTHRYS_HOME: process.env.OTHRYS_HOME! },
      signal: new AbortController().signal,
    })
    const {
      input,
      events,
    } = await driven({
      session,
      onEnd: ({ end }) => onTestFinished(end),
    })
    await until({
      what: 'the session to start',
      check: () => claude.sessions.length === 1,
    })
    await session.interrupt({ cancelQueued: false })
    input.push({
      id: 'after',
      text: 'a normal turn',
    })
    await until({
      what: 'the turn to end',
      check: () => session.snapshot().outcome !== undefined,
    })
    expect(session.snapshot().outcome?.status).toBe('completed')

    claude.plan({
      text: '/compact',
      compacting: true,
      compactTo: 3_000,
      hold: true,
    })
    input.push({
      id: 'compact',
      text: '/compact',
    })
    await until({
      what: 'the compacted count before stopping',
      check: () => contextCounts({ events }).at(-1) === 3_000,
    })
    await session.interrupt({ cancelQueued: false })
    await until({
      what: 'the stopped compaction result',
      check: () => session.snapshot().outcome?.status === 'interrupted',
    })
    expect(contextCounts({ events }).at(-1)).toBe(3_000)
  },
)

test(
  'a Codex Stop refuses the inputs it carried for the next turn, as stopped',
  async ({ onTestFinished }) => {
    const codex = fakeCodex()
    const held = codex.plan({
      text: 'start codex',
      hold: true,
    })
    onTestFinished(() => held.release())
    codex.plan({
      text: 'refused steer',
      refuse: true,
    })
    const session = await codexProvider({ spawnCodex: codex.spawnCodex }).open({
      cwd: process.env.TMPDIR!,
      settings: {},
      env: { OTHRYS_TITAN: 'codex-carried' },
      signal: new AbortController().signal,
    })
    const {
      input,
      events,
    } = await driven({
      session,
      onEnd: ({ end }) => onTestFinished(end),
    })
    input.push({
      id: 'open',
      text: 'start codex',
    })
    await until({
      what: 'the opening turn',
      check: () => session.snapshot().work.runningTurns.length === 1,
    })
    // Codex refuses to steer this message into the running turn, so it is carried to the next one.
    input.push({
      id: 'carried',
      text: 'refused steer',
    })
    await until({
      what: 'the input to be carried',
      check: () => events.some(event => typeof event === 'object' && event.type === 'input'
        && event.receipt.inputId === 'carried' && event.receipt.phase === 'carried'),
    })
    await session.interrupt({ cancelQueued: true })
    expect(refusedAsStopped({ events })).toEqual(['carried'])
    expect(session.snapshot().work.unsettledInputs).not.toContain('carried')
  },
)

test(
  'a Codex Stop ends the unfinished foreground commands, multi-line and with backslashes, and keeps the earlier and the background ones',
  async ({ onTestFinished }) => {
    const root = mkdtempSync(join(
      tmpdir(),
      'othrys-codex-processes-',
    ))
    onTestFinished(() => rmSync(
      root,
      {
        recursive: true,
        force: true,
      },
    ))
    const session = await codexProvider({
      spawnCodex: ({
        cwd,
        env,
      }) => spawn(
        process.execPath,
        [
          join(
            import.meta.dirname,
            '..',
            'setup',
            'fixtures',
            'codex-stop.mjs',
          ),
        ],
        {
          cwd,
          env,
          stdio: 'pipe',
        },
      ),
    }).open({
      cwd: root,
      settings: {},
      env: {},
      signal: new AbortController().signal,
    })
    const psBin = join(
      root,
      'bin',
    )
    mkdirSync(psBin)
    writeFileSync(
      join(
        psBin,
        'ps',
      ),
      `#!${process.execPath}
const fs = require('node:fs');
const cp = require('node:child_process');
const result = cp.spawnSync('/bin/ps', process.argv.slice(2), { encoding: 'utf8' });
let output = result.stdout || '';
const pidsFile = ${JSON.stringify(join(
  root,
  'pids.json',
))};
if (fs.existsSync(pidsFile)) {
  const pids = JSON.parse(fs.readFileSync(pidsFile, 'utf8'));
  output = output.split('\\n').map(line => {
    const pid = Number(line.trim().split(/\\s+/, 1)[0]);
    const start = pid === pids.earlier ? 'Wed Jan  1 00:00:00 2020'
      : [pids.foreground, pids.action].includes(pid) ? 'Thu Jan  1 00:00:00 2026' : undefined;
    return start ? line.replace(/([A-Z][a-z]{2} [A-Z][a-z]{2} +[0-9]+ [0-9:]+ [0-9]{4})/, start) : line;
  }).join('\\n');
}
process.stdout.write(output);
process.stderr.write(result.stderr || '');
process.exitCode = result.status ?? 1;
`,
      { mode: 0o755 },
    )
    const originalPath = process.env.PATH
    process.env.PATH = `${psBin}:${originalPath}`
    onTestFinished(() => {
      process.env.PATH = originalPath
    })
    const turnClock = vi.spyOn(
      Date,
      'now',
    ).mockReturnValue(Date.UTC(
      2026,
      0,
      1,
      0,
      0,
      1,
    ))
    onTestFinished(() => turnClock.mockRestore())
    const {
      input,
      events,
    } = await driven({
      session,
      onEnd: ({ end }) => onTestFinished(end),
    })
    input.push({
      id: 'foreground',
      text: 'Run the synthetic foreground command',
    })
    await until({
      what: 'the foreground commands to start',
      check: () => existsSync(join(
        root,
        'pids.json',
      )) && existsSync(join(
        root,
        'started',
      )) && session.snapshot().work.runningTurns.length === 1
        && events.some(event => typeof event === 'object' && event.type === 'tool'
          && event.id === 'background' && !event.running),
    })
    turnClock.mockRestore()
    const pids = JSON.parse(readFileSync(
      join(
        root,
        'pids.json',
      ),
      'utf8',
    )) as {
      earlier: number
      background: number
      foreground: number
      action: number
    }

    const alive = ({ pid }: { pid: number }) => {
      try {
        process.kill(
          pid,
          0,
        )

        return true
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ESRCH') {
          return false
        }

        throw error
      }
    }

    onTestFinished(() => {
      for (const pid of [
        pids.earlier,
        pids.background,
        pids.foreground,
        pids.action,
      ]) {
        if (alive({ pid })) {
          process.kill(
            pid,
            'SIGKILL',
          )
        }
      }
    })

    await session.interrupt({ cancelQueued: true })
    await until({
      what: 'the interrupted outcome',
      check: () => session.snapshot().outcome?.status === 'interrupted',
    })
    expect(session.snapshot().outcome?.stoppedProcesses).toEqual(expect.arrayContaining([
      pids.foreground,
      pids.action,
    ]))
    await until({
      what: 'the foreground commands to exit',
      check: () => !alive({ pid: pids.foreground }) && !alive({ pid: pids.action }),
    })
    expect(existsSync(join(
      root,
      'completed',
    ))).toBe(false)
    expect(existsSync(join(
      root,
      'completed-action',
    ))).toBe(false)
    expect(alive({ pid: pids.earlier })).toBe(true)
    expect(alive({ pid: pids.background })).toBe(true)
  },
)

test(
  'Codex process cleanup that cannot read the process table logs and ends nothing instead of throwing',
  async () => {
    const path = process.env.PATH

    const unreadable = async <T>({ run }: { run(): Promise<T> }) => {
      // Without ps, reading the table fails.
      process.env.PATH = '/nonexistent'

      try {
        return await run()
      } finally {
        process.env.PATH = path
      }
    }

    // A table that cannot be read when Stop captures the commands.
    const stopping = codexProcesses({ pid: process.pid })
    stopping.begin()
    stopping.command({
      id: 'foreground',
      commands: ['sleep 120'],
      completed: false,
    })
    expect(await (await unreadable({ run: () => stopping.capture() }))()).toEqual([])
  },
)

test(
  'Codex Send now interrupts the step and starts a turn that points at the steered message instead of repeating it',
  async ({ onTestFinished }) => {
    const codex = fakeCodex()
    const held = codex.plan({
      text: 'start codex',
      hold: true,
    })
    onTestFinished(() => held.release())
    const session = await codexProvider({ spawnCodex: codex.spawnCodex }).open({
      cwd: process.env.TMPDIR!,
      settings: {},
      env: { OTHRYS_TITAN: 'codex-now' },
      signal: new AbortController().signal,
    })
    const {
      input,
      events,
    } = await driven({
      session,
      onEnd: ({ end }) => onTestFinished(end),
    })
    input.push({
      id: 'open',
      text: 'start codex',
    })
    await until({
      what: 'the opening turn',
      check: () => session.snapshot().work.runningTurns.length === 1,
    })
    input.push({
      id: 'steer',
      text: 'answer ONLY LATEST_MESSAGE',
    })
    await until({
      what: 'the steered message to be confirmed',
      check: () => events.some(event => typeof event === 'object' && event.type === 'input'
        && event.receipt.inputId === 'steer' && event.receipt.phase === 'confirmed'),
    })
    const nativeInputs = readFileSync(
      session.path!,
      'utf8',
    ).trim()
      .split('\n')
      .map(line => readTranscriptRecord({ record: JSON.parse(line) }))
      .filter(record => record.role === 'user')
      .flatMap(record => record.messages.map(message => message.text))
    expect(nativeInputs.filter(text => text.includes('LATEST_MESSAGE'))).toHaveLength(1)
    await session.interrupt({ cancelQueued: false })
    await until({
      what: 'the continuation turn to start',
      check: () => codex.sessions[0]!.received.length === 3,
    })
    expect(codex.sessions[0]!.received[2]).toContain('Answer their latest message above')
    expect(codex.sessions[0]!.received[2]).not.toContain('LATEST_MESSAGE')
  },
)

test(
  'a failed Claude context read reaches the session reader without delivering input',
  async () => {
    const claude = fakeClaude()
    const session = await openClaude({
      claude,
      context: async () => {
        throw new Error('Memory access kept changing; retry the command')
      },
    })

    const input = async function* () {
      yield {
        id: 'rejected-context',
        text: 'must not arrive',
        images: [],
      }
    }

    const read = async () => {
      for await (const event of session.run({
        input: input(),
      })) {
        expect(event).not.toMatchObject({
          type: 'input',
          receipt: { phase: 'taken' },
        })
      }
    }

    try {
      await expect(read()).rejects.toThrow('Memory access kept changing; retry the command')
      expect(claude.sessions[0]?.received ?? []).toEqual([])
    } finally {
      session.close()
    }
  },
)

type ContextReading = {
  used: number
  window?: number
}

// Waits until the owner's usage view of the task shows a context that check accepts.
const contextReported = ({
  titan,
  key,
  what,
  check,
}: {
  titan: Titan
  key: string
  what: string
  check({ context }: { context: ContextReading }): boolean
}) => until({
  what,
  check: async () => {
    const { context } = await titan.owner({
      args: [
        'titan',
        'usage',
        '--task',
        key,
      ],
    }) as { context?: ContextReading }

    return context !== undefined && check({ context })
  },
})

const reply = ({
  titan,
  key,
  text,
}: {
  titan: Titan
  key: string
  text: string
}) => titan.owner({
  args: [
    'reply',
    key,
    '--text',
    text,
  ],
})

test(
  'Claude\'s context reading takes the compacted size at once, keeps it across a restart, has the same window live and after the restart even when a turn ends on its compaction, and follows a new window once a turn ends',
  async () => {
    const titan = await othrys.titan()
    const key = 'claude-context'
    const { worker } = await titan.startTask({ key })
    const recorded = othrys.claude.context
    await contextReported({
      titan,
      key,
      what: 'the first turn\'s context',
      check: ({ context }) => context.used === recorded.used && context.window === recorded.window,
    })

    const compactionTurn = othrys.claude.plan({
      titan: titan.id,
      text: '/compact',
      compacting: true,
      compactTo: 3_000,
      hold: true,
    })
    await reply({
      titan,
      key,
      text: '/compact',
    })

    await contextReported({
      titan,
      key,
      what: 'the compacted size before the turn ends',
      check: ({ context }) => context.used === 3_000,
    })
    expect(worker.answered).toBe(1)

    compactionTurn.release()
    await until({
      what: 'the compaction turn to end',
      check: () => worker.answered === 2,
    })
    await contextReported({
      titan,
      key,
      what: 'the model\'s window after compaction ends the turn without a reply',
      check: ({ context }) => context.window === recorded.window,
    })

    await othrys.restart()
    await contextReported({
      titan,
      key,
      what: 'the compacted size from the transcript after the restart',
      check: ({ context }) => context.used === 3_000,
    })

    const resumedTurn = othrys.claude.plan({
      titan: titan.id,
      match: ({ text }) => text.includes('carry on'),
      hold: true,
      window: 200_000,
    })
    await reply({
      titan,
      key,
      text: 'carry on',
    })
    const resumedSession = await until({
      what: 'the session to resume',
      check: () => othrys.claude.sessions.find(({
        id,
        resumed,
      }) => id === worker.id && resumed),
    })
    await contextReported({
      titan,
      key,
      what: 'the window while the resumed turn runs',
      check: ({ context }) => context.window === recorded.window,
    })
    expect(resumedSession.answered).toBe(0)

    resumedTurn.release()
    await contextReported({
      titan,
      key,
      what: 'the window of the model the turn switched to',
      check: ({ context }) => context.window === 200_000,
    })
  },
)

test(
  'Codex\'s context reading follows the count it reports after an auto-compaction and in a resumed thread',
  async () => {
    const titan = await othrys.titan()
    const key = 'codex-context'
    const { worker } = await titan.startTask({
      key,
      harness: 'codex',
    })
    const recorded = othrys.codex.context
    await contextReported({
      titan,
      key,
      what: 'the first turn\'s context',
      check: ({ context }) => context.used === recorded.used && context.window === recorded.window,
    })

    const task = await titan.task({ key })
    const log = prepareWorkerLogFile({ taskId: task.id })
    othrys.codex.plan({
      titan: titan.id,
      match: ({ text }) => text.includes('keep going'),
      compactTo: 9_000,
      beforeStop: () => appendFileSync(
        log,
        'waiting: Waiting for the next usage instruction\n',
      ),
    })
    await reply({
      titan,
      key,
      text: 'keep going',
    })
    await contextReported({
      titan,
      key,
      what: 'the count after the compaction',
      check: ({ context }) => context.used === 9_000 && context.window === recorded.window,
    })

    await othrys.restart()
    await reply({
      titan,
      key,
      text: 'after the restart',
    })
    await until({
      what: 'the thread to resume',
      check: () => othrys.codex.sessions.find(({
        id,
        resumed,
      }) => id === worker.id && resumed),
    })
    await contextReported({
      titan,
      key,
      what: 'the resumed thread\'s count',
      check: ({ context }) => context.used === recorded.used && context.window === recorded.window,
    })
  },
)

test(
  'worker log catch-up commits bounded batches and drops an oversized partial line across a restart and a restored file',
  async () => {
    const titan = await othrys.titan()
    const { worker } = await titan.startTask({ key: 'bounded-log' })
    const task = await titan.task({ key: 'bounded-log' })
    const path = join(
      worker.env.OTHRYS_TASK_DIR!,
      'worker.log',
    )
    const burst = Array.from(
      { length: 1000 },
      (
        _,
        index,
      ) => `note: batch entry ${index} ${'x'.repeat(1024)}\n`,
    ).join('')
    const first = await withWriter({
      titanId: titan.id,
      fn: ({ writer }) => {
        writeFileSync(
          path,
          burst,
        )
        const from = writer.state.seq
        foldWorkerLog({
          writer,
          task: task.id,
        })

        return {
          off: writer.state.cards[task.id]!.workerLog!.latest.off,
          events: writer.state.seq - from,
        }
      },
    })
    expect(first.off).toBeLessThan(Buffer.byteLength(burst))
    expect(first.off).toBeLessThanOrEqual(64 * 1024)
    expect(first.events).toBeLessThanOrEqual(256)
    await until({
      what: 'all remaining batches fold without another append',
      check: async () => (await titan.task({ key: task.id })).latest?.startsWith('batch entry 999 '),
    })
    const shortLine = 'note: short report\n'
    const shortBurst = shortLine.repeat(256)
    const shortBatchBytes = await withWriter({
      titanId: titan.id,
      fn: ({ writer }) => {
        appendFileSync(
          path,
          shortBurst,
        )
        foldWorkerLog({
          writer,
          task: task.id,
        })

        return writer.state.cards[task.id]!.workerLog!.latest.off - Buffer.byteLength(burst)
      },
    })
    expect(shortBatchBytes).toBe(128 * Buffer.byteLength(shortLine))
    appendFileSync(
      path,
      `note: oversized complete ${'x'.repeat(17 * 1024)}\nnote: valid after complete line\n`,
    )
    await until({
      what: 'a valid line follows an oversized complete report',
      check: async () => (await titan.task({ key: task.id })).latest === 'valid after complete line',
    })
    appendFileSync(
      path,
      'note: ' + 'x'.repeat(200_000),
    )
    await until({
      what: 'an oversized incomplete line produces a visible warning',
      check: async () => (await titan.task({ key: task.id })).latest?.includes('exceeds the worker.log line limit'),
    })
    await until({
      what: 'the incomplete line is drained before restart',
      check: async () => (await titan.owner({
        args: [
          'task',
          'show',
          task.id,
          '--full',
        ],
      })).task.workerLog?.latest.off === readFileSync(path).length,
    })
    await othrys.restart()
    appendFileSync(
      path,
      'note: this is still the discarded line\nnote: valid after the oversized line\n',
    )
    await until({
      what: 'the next valid line survives after restart',
      check: async () => (await titan.task({ key: task.id })).latest === 'valid after the oversized line',
    })
    appendFileSync(
      path,
      `note: ${'x'.repeat(20 * 1024)}`,
    )
    const report = readFileSync(
      path,
      'utf8',
    )
    await until({
      what: 'the second oversized partial line to be discarded',
      check: async () => (await titan.owner({
        args: [
          'task',
          'show',
          task.id,
          '--full',
        ],
      })).task.workerLog?.latest.off === Buffer.byteLength(report),
    })
    writeFileSync(
      path,
      '',
    )
    await until({
      what: 'the truncation warning',
      check: async () => (await titan.task({ key: task.id })).latest?.includes('was truncated'),
    })
    writeFileSync(
      path,
      `${report}blocked: not a separate report\nnote: valid after restoration\n`,
    )
    await until({
      what: 'the restored report to continue after the discarded line',
      check: async () => (await titan.task({ key: task.id })).latest === 'valid after restoration',
    })
    const history = (await titan.owner({
      args: [
        'task',
        'history',
        task.id,
        '--limit',
        '100',
      ],
    })).events
    expect(JSON.stringify(history)).not.toContain('not a separate report')
    expect(JSON.stringify(history)).not.toContain('this is still the discarded line')
    expect(JSON.stringify(history)).not.toContain('oversized complete')
  },
)

test(
  'an existing Titan-local worker report is read after moving the task',
  async () => {
    const source = await othrys.titan()
    const target = await othrys.titan()
    const created = await source.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--title',
        'Keep the existing worker report',
      ],
    })
    const task = created.card.id as string
    const directory = taskFolder({ task })
    const report = join(
      directory,
      'worker.log',
    )
    mkdirSync(
      directory,
      { recursive: true },
    )
    writeFileSync(
      report,
      'note: report written before upgrading\n',
    )
    await source.owner({
      args: [
        'task',
        'move',
        task,
        '--to-titan',
        target.id,
      ],
    })
    appendFileSync(
      join(
        taskFolder({ task }),
        'worker.log',
      ),
      'note: report written after moving\n',
    )
    await until({
      what: 'the destination reads the existing worker report',
      check: async () => (await target.task({ key: task })).latest === 'report written after moving',
    })
  },
)

test(
  'worker log status and complete lines survive restarts',
  async () => {
    const titan = await othrys.titan()
    const taskRoot = join(
      process.env.OTHRYS_HOME!,
      'runtime',
      'tasks',
    )
    quietNativeWatch({ root: taskRoot })
    const { worker } = await titan.startTask({ key: 'facts' })
    await until({
      what: 'idle worker status',
      check: async () => (await titan.task({ key: 'facts' })).status === 'idle',
    })
    const path = join(
      worker.env.OTHRYS_TASK_DIR!,
      'worker.log',
    )
    writeFileSync(
      path,
      'blocked: waiting for access\n',
    )
    const full = async () => (await titan.owner({
      args: [
        'task',
        'show',
        'facts',
        '--full',
      ],
    })).task
    await until({
      what: 'worker log block',
      check: async () => (await full()).workerLog?.status?.code === 'blocked',
    })
    expect((await titan.task({ key: 'facts' })).status).toBe('blocked')
    writeFileSync(
      path,
      'note: reviewed café\u2028failure\nneeds-you: choose an account',
      { flag: 'a' },
    )
    const blocked = await until({
      what: 'note folded without a partial status line',
      check: async () => {
        const result = await titan.owner({
          args: [
            'task',
            'show',
            'facts',
            '--full',
          ],
        })

        return result.task.workerLog?.latest.text === 'reviewed café\u2028failure' && result.task
      },
    })
    expect(blocked.workerLog.status.code).toBe('blocked')
    writeFileSync(
      path,
      '\n',
      { flag: 'a' },
    )
    await until({
      what: 'completed needs-you line saved as plain status',
      check: async () => (await full()).needsYou?.text === 'choose an account',
    })
    expect(await titan.task({ key: 'facts' })).toMatchObject({
      status: 'needs you',
      latest: 'choose an account',
    })
    await titan.owner({
      args: [
        'send',
        '--task',
        'facts',
        '--text',
        'Use the shared account',
        '--about',
        'update',
        '--actor',
        'titan',
      ],
    })
    await until({
      what: 'the worker to hear the follow-up',
      check: () => worker.received.some(text => text.includes('Use the shared account')),
    })
    expect((await full()).needsYou).toBeFalsy()
    writeFileSync(
      path,
      'link: https://example.com/preview Preview\ndone: implementation complete\n',
      { flag: 'a' },
    )
    await until({
      what: 'done worker log',
      check: async () => (await titan.owner({
        args: [
          'task',
          'show',
          'facts',
          '--full',
        ],
      })).task.workerLog?.status.code === 'done',
    })
    const done = await titan.owner({
      args: [
        'task',
        'show',
        'facts',
        '--full',
      ],
    })
    expect(done.task.links).toContainEqual({
      kind: 'url',
      url: 'https://example.com/preview',
      title: 'Preview',
      src: 'worker',
    })
    expect(done.task.workerLog.latest.off).toBe(Buffer.byteLength(readFileSync(
      path,
      'utf8',
    )))
    expect(done.task.doneAt).toBeUndefined()
    expect((await titan.task({ key: 'facts' })).status).toBe('finished')
    await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--key',
        'unreadable-log',
        '--title',
        'Unreadable worker log',
      ],
    })
    const unreadable = await titan.task({ key: 'unreadable-log' })
    const unreadableDir = join(
      taskRoot,
      unreadable.id,
    )
    mkdirSync(
      unreadableDir,
      { recursive: true },
    )
    const unreadableLog = join(
      unreadableDir,
      'worker.log',
    )
    const unavailable = await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--title',
        'Unavailable worker log directory',
      ],
    })
    const unavailableDir = join(
      taskRoot,
      unavailable.card.id,
    )
    const filesystem = await vi.importActual<typeof import('node:fs')>('node:fs')
    const taskLog = join(
      taskFolder({ task: done.task.id }),
      'task.log',
    )
    let attempts = 0
    // eslint-disable-next-line othrys/object-params -- Node owns openSync's positional signature.
    vi.mocked(openSync).mockImplementation((...args) => {
      const [
        file,
        flags,
      ] = args

      if (String(file) === taskLog && typeof flags === 'number' && (flags & constants.O_APPEND)) {
        attempts++

        if (attempts === 1) {
          throw Object.assign(
            new Error('injected initial worker log append failure'),
            { code: 'EIO' },
          )
        }
      }

      return filesystem.openSync(...args)
    })
    onTestFinished(() => {
      vi.mocked(openSync).mockImplementation(filesystem.openSync)
    })
    await othrys.restart({
      whileStopped: () => {
        rmSync(
          unavailableDir,
          {
            recursive: true,
            force: true,
          },
        )
        writeFileSync(
          unavailableDir,
          'A file occupies the task directory',
        )
        rmSync(
          unreadableLog,
          { force: true },
        )
        symlinkSync(
          'worker.log',
          unreadableLog,
        )
        writeFileSync(
          path,
          'note: completed offline\nnote: partial',
          { flag: 'a' },
        )
      },
    })
    rmSync(unreadableLog)
    rmSync(unavailableDir)
    const restored = await until({
      what: 'the offline line to recover after its first write fails',
      check: async () => {
        const shown = await titan.owner({
          args: [
            'task',
            'show',
            'facts',
            '--full',
          ],
        })

        return shown.task.workerLog?.latest.text === 'completed offline' && shown
      },
    })
    expect(attempts).toBeGreaterThan(1)
    expect(restored.task.workerLog.status).toEqual(done.task.workerLog.status)
    expect(restored.task.workerLog.latest.text).toBe('completed offline')
    writeFileSync(
      path,
      ' suffix\n',
      { flag: 'a' },
    )
    await until({
      what: 'partial offline line to complete',
      check: async () => (await full()).workerLog?.latest.text === 'partial suffix',
    })
    const history = await titan.owner({
      args: [
        'task',
        'history',
        'facts',
        '--limit',
        '100',
      ],
    })
    const lines = history.events.filter((event: { type: string }) => event.type === 'task.worker-line')
    expect(lines).toHaveLength(7)
    expect(new Set(lines.map((event: { id: string }) => event.id)).size).toBe(7)
    await titan.chat({text:'Acknowledge the completed worker-log results.'})
    const pendingReports=(loadTitan({titanId:titan.id}).state.contextNotes??[])
      .filter(note=>note.task===done.task.id && note.report)
    await until({
      what:'the worker-log results to be presented',
      check:()=>pendingReports.every(note=>(loadTitan({titanId:titan.id}).state.contextNotes??[])
        .some(current=>current.id===note.id&&current.presented)),
    })
    await titan.owner({
      args:[
        'titan',
        'processed',
        ...pendingReports.map(note=>note.id),
      ],
    })
    await workerLine({
      titan,
      key: 'facts',
      line: 'unknown: visible warning',
    })
    const invalid = await titan.owner({
      args: [
        'task',
        'show',
        'facts',
        '--full',
      ],
    })
    expect(invalid.task.workerLog.latest).toMatchObject({
      code: 'invalid',
      text: 'unknown: visible warning',
    })
    expect(invalid.task.workerLog.status.code).toBe('done')
    expect((await titan.task({ key: 'facts' })).latest).toContain('Invalid worker.log line')
    await workerLine({
      titan,
      key: 'facts',
      line: 'blocked: bad\0input',
    })
    expect(await titan.task({ key: 'facts' })).toMatchObject({
      status: 'finished',
      latest: 'Invalid worker.log line: blocked: bad\\0input',
    })
    await workerLine({
      titan,
      key: 'facts',
      line: 'link: javascript:alert(1)',
    })
    expect((await titan.owner({
      args: [
        'task',
        'show',
        'facts',
        '--full',
      ],
    })).task.links).toHaveLength(1)

    expect((await titan.task({ key: 'facts' })).status).toBe('finished')
    expect((await titan.ownerRefused({
      args: [
        'task',
        'status',
        'facts',
        'working',
      ],
    })).code).toBe('VALIDATION_ERROR')
    await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--key',
        'completed-worker',
        '--title',
        'Completed outside work',
      ],
    })
    await workerLine({
      titan,
      key: 'completed-worker',
      line: 'done: outside work complete',
    })
    expect((await titan.task({ key: 'completed-worker' })).status).not.toBe('done')
    await titan.owner({
      args: [
        'outcome',
        'completed-worker',
        'done',
      ],
    })
    await titan.owner({
      args: [
        'task',
        'hide',
        'completed-worker',
      ],
    })
    const completed = await titan.task({ key: 'completed-worker' })
    const hiddenLog = join(
      process.env.OTHRYS_HOME!,
      'runtime',
      'tasks',
      completed.id,
      'worker.log',
    )
    await othrys.restart({
      whileStopped: () => writeFileSync(
        hiddenLog,
        'note: recorded while hidden\n',
        { flag: 'a' },
      ),
    })
    await until({
      what: 'the line recorded while hidden to be folded after the restart',
      check: async () => (await titan.task({ key: 'completed-worker' })).latest === 'recorded while hidden',
    })
    expect((await titan.task({ key: 'completed-worker' })).status).toBe('done')
    writeFileSync(
      path,
      'note: truncated\n',
    )
    await until({
      what: 'a visible truncation warning while commands keep working',
      check: async () => (await titan.task({ key: 'facts' })).latest?.includes('worker.log was truncated'),
    })
    expect((await titan.owner({
      args: [
        'task',
        'show',
        'facts',
        '--full',
      ],
    })).task.workerLog.status.code).toBe('done')
    renameSync(
      path,
      `${path}.old`,
    )
    writeFileSync(
      path,
      'note: restored append stream\n',
    )
    await until({
      what: 'the replacement log to resume updates',
      check: async () => (await titan.task({ key: 'facts' })).latest === 'restored append stream',
    })
    await titan.owner({
      args: [
        'titan',
        'set',
        '--command',
        'printenv OTHRYS_TASK > launch.txt; printenv OTHRYS_TASK > legacy-launch.txt; test -n "$OTHRYS_TASK_DIR" && printf "note: command update\\n" >> "$OTHRYS_TASK_DIR/worker.log"',
      ],
    })
    const commandFolder = titan.folder({ name: 'command-worker' })
    await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--key',
        'command-worker',
        '--title',
        'Command worker',
        '--folder',
        commandFolder,
      ],
    })
    expect(await titan.owner({
      args: [
        'task',
        'start',
        'command-worker',
        '--via',
        'command',
        '--event-id',
        'command-worker-launch',
      ],
    })).toMatchObject({
      via: 'command',
      folder: commandFolder,
    })
    await until({
      what: 'the command worker to write through its task directory environment',
      check: async () => (await titan.task({ key: 'command-worker' })).latest === 'command update',
    })
    const commandTask = await titan.task({ key: 'command-worker' })
    expect(readFileSync(
      join(
        commandFolder,
        'launch.txt',
      ),
      'utf8',
    ).trim()).toBe(commandTask.id)
    expect(readFileSync(
      join(
        commandFolder,
        'legacy-launch.txt',
      ),
      'utf8',
    ).trim()).toBe(commandTask.id)

    rmSync(
      commandFolder,
      { recursive: true },
    )

    for (const route of [
      'firstmate',
      'paseo',
    ]) {
      expect(await titan.ownerRefused({
        args: [
          'task',
          'start',
          'command-worker',
          '--via',
          route,
          '--event-id',
          'command-worker-launch',
        ],
      }))
        .toMatchObject({
          code: 'VALIDATION_ERROR',
          error: expect.stringContaining(route),
        })
    }

    expect(await titan.owner({
      args: [
        'task',
        'start',
        'command-worker',
        '--via',
        'command',
        '--event-id',
        'command-worker-launch',
      ],
    }))
      .toMatchObject({ event: 'none: duplicate' })
  },
)

test(
  'native turn facts ignore compact summaries and root-sidechain records',
  () => {
    for (const [
      type,
      activity,
    ] of [
        [
          'task_started',
          'working',
        ],
        [
          'task_complete',
          'finished',
        ],
        [
          'turn_aborted',
          'finished',
        ],
      ]) {
      expect(readTranscriptRecord({
        record: {
          type: 'event_msg',
          timestamp: '2026-11-19T10:00:00Z',
          payload: { type },
        },
      }).activity).toBe(activity)
    }

    expect(readTranscriptRecord({
      record: {
        type: 'response_item',
        payload: {
          type: 'message',
          role: 'assistant',
          phase: 'final_answer',
          content: [],
        },
      },
    }).activity).toBeUndefined()

    const assistant = {
      type: 'assistant',
      message: {
        stop_reason: 'end_turn',
        content: [],
      },
    }
    expect(readTranscriptRecord({ record: assistant }).activity).toBe('finished')
    expect(readTranscriptRecord({
      record: {
        ...assistant,
        isSidechain: true,
      },
    }).activity).toBeUndefined()
    expect(readTranscriptRecord({
      record: {
        ...assistant,
        isSidechain: true,
      },
      subagent: true,
    }).activity).toBe('finished')
    expect(readTranscriptRecord({
      record: {
        type: 'user',
        isCompactSummary: true,
        message: { content: 'Context summary' },
      },
    }).activity).toBeUndefined()
  },
)

test(
  'repeated working observations and child turns do not reset a cut worker’s resume limit',
  async () => {
    const titan = await othrys.titan()
    const folder = titan.folder({ name: 'resume-limit' })
    await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--key',
        'migration',
        '--title',
        'Resume limit',
        '--folder',
        folder,
      ],
    })
    othrys.claude.plan({
      titan: titan.id,
      match: ({ text }) => text.includes('<othrys-worker'),
      hold: true,
    })
    await titan.owner({
      args: [
        'task',
        'start',
        'migration',
      ],
    })
    await titan.agent({ cwd: folder })
    const agent = (await titan.owner({
      args: [
        'task',
        'show',
        'migration',
        '--full',
      ],
    })).task.agent

    for (let attempt = 0; attempt < 3; attempt++) {
      await titan.owner({
        args: [
          'push',
          '--key',
          'migration',
          '--file',
          '-',
        ],
        input: JSON.stringify({
          agent,
          activity: 'working',
        }),
      })
      await titan.owner({
        args: [
          'push',
          '--key',
          `child-${attempt}`,
          '--file',
          '-',
        ],
        input: JSON.stringify({
          agent: {
            ...agent,
            agentId: `child-${attempt}`,
            host: undefined,
          },
          activity: 'working',
        }),
      })
      othrys.claude.plan({
        titan: titan.id,
        match: ({ text }) => text.includes('Othrys restarted'),
        hold: true,
      })
      await othrys.restart()
      await until({
        what: 'the next cut turn to resume',
        check: () => othrys.claude.sessions.filter(session => session.cwd === folder)
          .length === attempt + 2,
      })
    }

    await titan.owner({
      args: [
        'push',
        '--key',
        'migration',
        '--file',
        '-',
      ],
      input: JSON.stringify({
        agent,
        activity: 'working',
      }),
    })
    await othrys.restart({ restored: titan })
    expect(othrys.claude.sessions.filter(session => session.cwd === folder)).toHaveLength(4)
    expect((await titan.owner({
      args: [
        'task',
        'show',
        'migration',
        '--full',
      ],
    })).task.activity).toBe('interrupted')

    othrys.claude.plan({
      titan: titan.id,
      match: ({ text }) => text.includes('Othrys restarted'),
      hold: true,
    })
    const nativeSession = Object.values(loadTitan({
      titanId: titan.id,
    }).state.sessions ?? {}).find(session =>
      session.agent.sessionId === agent.sessionId && !session.agent.agentId)!
    await othrys.restart({
      whileStopped: () => {
        const at = new Date().toISOString()
        const records = [
          {
            type: 'assistant',
            uuid: '3a5f6548-960d-4a17-829b-883fe5160651',
            timestamp: at,
            message: {
              id: 'msg_closed_turn',
              role: 'assistant',
              content: [],
              stop_reason: 'end_turn',
            },
          },
          {
            type: 'user',
            uuid: 'cb825ede-2319-4d3e-83eb-e68b570aa20b',
            timestamp: at,
            message: {
              role: 'user',
              content: 'Start a separate turn after interruption',
            },
          },
        ]
        appendFileSync(
          nativeSession.agent.transcriptPath!,
          `${records.map(record => JSON.stringify(record)).join('\n')}\n`,
        )
      },
    })
    await until({
      what: 'the new cut turn to resume independently after interruption',
      check: () => othrys.claude.sessions.filter(session => session.cwd === folder).length === 5,
    })
  },
)

test(
  'a working sub-agent of an outside session keeps its task running after that session finishes',
  async () => {
    const titan = await othrys.titan()
    const report = ({
      agentId,
      activity,
    }: {
      agentId?: string
      activity: string
    }) => titan.owner({
      args: [
        'push',
        '--key',
        agentId ?? 'outside-parent',
        '--file',
        '-',
      ],
      input: JSON.stringify({
        agent: {
          provider: 'claude-code',
          sessionId: 'outside-parent-session',
          agentId,
        },
        activity,
      }),
    })
    const status = async () => (await titan.task({ key: 'outside-parent' })).status
    await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--key',
        'outside-parent',
        '--title',
        'Outside parent',
      ],
    })
    await report({ activity: 'finished' })
    await report({
      agentId: 'explore',
      activity: 'working',
    })
    expect(await status()).toBe('running')
    await report({
      agentId: 'explore',
      activity: 'finished',
    })
    expect(await status()).toBe('idle')
  },
)

test(
  'outside sessions attach by id and by the caller tmux or Herdr pane',
  async () => {
    const titan = await othrys.titan()
    const folder = titan.folder({ name: 'outside-session' })
    await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--key',
        'outside-task',
        '--title',
        'Outside task',
      ],
    })
    const task = await titan.task({ key: 'outside-task' })
    await titan.owner({
      args: [
        'push',
        '--key',
        'outside-session',
        '--file',
        '-',
      ],
      input: JSON.stringify({
        agent: {
          provider: 'codex',
          sessionId: 'outside-session',
          cwd: folder,
        },
        terminal: {
          tty: '/dev/ttys99999',
          tmux: '/tmp/test-tmux',
          tmuxPane: '%1',
          herdrSession: 'test-session',
          herdrPane: 'pane-1',
        },
        activity: 'finished',
      }),
    })
    await titan.owner({
      args: [
        'task',
        'attach',
        task.id,
        '--session',
        'codex:outside-session',
      ],
    })
    expect((await titan.task({ key: task.id })).worker).toBe('codex:outside-session')
    await titan.owner({
      args: [
        'task',
        'detach',
        task.id,
      ],
    })
    expect((await titan.task({ key: task.id })).worker).toMatch(/^none(?::|$)/)

    for (const identity of [
      { TMUX_PANE: '%1' },
      { HERDR_PANE_ID: 'pane-1' },
    ]) {
      const attached = await operation({
        args: [
          'task',
          'attach',
          task.id,
          '--session',
          'self',
          '--titan',
          titan.id,
        ],
        env: {
          ...process.env,
          TMUX_PANE: undefined,
          HERDR_PANE_ID: undefined,
          ...identity,
        },
      })
      expect(attached.status).toBe(0)
      expect((await titan.task({ key: task.id })).worker).toBe('codex:outside-session')
      await titan.owner({
        args: [
          'task',
          'detach',
          task.id,
        ],
      })
    }

    const listed = parsed(await operation({
      args: [
        'task',
        'sessions',
        '--titan',
        titan.id,
      ],
      env: process.env,
    }))
    expect(listed.sessions).toEqual(expect.arrayContaining([expect.objectContaining({ id: 'codex:outside-session' })]))
  },
)

test(
  'attaching another session to a task frees the one it had, and attaching one to a queued task takes the task out of the queue',
  async () => {
    const titan = await othrys.titan()
    const project = titan.folder({ name: 'attached-sessions' })
    await titan.owner({
      args: [
        'project',
        'add',
        project,
      ],
    })

    for (const key of [
      'first',
      'queued',
    ]) {
      await titan.owner({
        args: [
          'task',
          'create',
          '--no-start',
          '--key',
          key,
          '--title',
          `The ${key} task`,
          '--project',
          project,
        ],
      })
    }

    const attach = ({
      task,
      session,
    }: {
      task: string
      session: string
    }) => titan.owner({
      args: [
        'task',
        'attach',
        task,
        '--session',
        `codex:${session}`,
      ],
    })

    for (const [
      index,
      session,
    ] of [
        'earlier',
        'later',
      ].entries()) {
      await titan.owner({
        args: [
          'push',
          '--key',
          session,
          '--file',
          '-',
        ],
        input: JSON.stringify({
          agent: {
            provider: 'codex',
            sessionId: session,
            cwd: project,
          },
          terminal: { tty: `/dev/ttys9999${index}` },
        }),
      })
      await attach({
        task: 'first',
        session,
      })
      expect((await titan.task({ key: 'first' })).worker).toBe(`codex:${session}`)
    }

    expect((await titan.owner({
      args: [
        'task',
        'sessions',
      ],
    })).sessions).toContainEqual(expect.objectContaining({
      id: 'codex:earlier',
      task: 'none',
    }))

    await titan.owner({
      args: [
        'task',
        'queue',
        'queued',
        '--behind',
        'first',
      ],
    })
    expect((await titan.task({ key: 'queued' })).queue).toBeDefined()
    await attach({
      task: 'queued',
      session: 'later',
    })
    const queued = await titan.task({ key: 'queued' })
    expect(queued.queue).toBeUndefined()
    expect(queued.worker).toBe('codex:later')
  },
)

test(
  'a Titan command refuses a stale revision, runs in the selected folder and replays after the folder disappears',
  async () => {
    const titan = await othrys.titan()
    const folder = titan.folder({ name: 'titan-command' })
    const receipt = join(
      folder,
      'launch.txt',
    )
    await titan.owner({
      args: [
        'titan',
        'set',
        '--command',
        'printenv OTHRYS_TASK > launch.txt',
      ],
    })
    expect(await titan.ownerRefused({
      args: [
        'titan',
        'start',
        '--folder',
        folder,
        '--if-revision',
        '1',
      ],
    })).toMatchObject({ code: 'REVISION_CONFLICT' })
    expect(existsSync(receipt)).toBe(false)
    expect(await titan.owner({
      args: [
        'titan',
        'start',
        '--folder',
        folder,
        '--event-id',
        'titan-command-launch',
        '--if-revision',
        '0',
      ],
    }))
      .toMatchObject({
        via: 'command',
        folder,
      })
    await until({
      what: 'the command to receive Titan context in its launch folder',
      check: () => existsSync(receipt) && readFileSync(
        receipt,
        'utf8',
      ).trim() === '$titan',
    })
    rmSync(
      folder,
      { recursive: true },
    )

    expect(await titan.ownerRefused({
      args: [
        'titan',
        'start',
        '--via',
        'paseo',
        '--event-id',
        'titan-command-launch',
      ],
    })).toMatchObject({
      code: 'VALIDATION_ERROR',
      error: expect.stringContaining('paseo'),
    })

    expect(await titan.owner({
      args: [
        'titan',
        'start',
        '--folder',
        folder,
        '--event-id',
        'titan-command-launch',
      ],
    }))
      .toMatchObject({ event: 'none: duplicate' })
    expect(await titan.ownerRefused({
      args: [
        'titan',
        'start',
        '--folder',
        folder,
      ],
    }))
      .toMatchObject({ code: 'VALIDATION_ERROR' })
  },
)

test(
  'usage stays scoped to its Titan and follows a moving native worker',
  async () => {
    const source = await othrys.titan()
    const peer = await othrys.titan()
    const destination = await othrys.titan()
    const { worker } = await source.startTask({
      key: 'usage-source',
      harness: 'codex',
    })
    othrys.codex.reuseNextSession({ id: worker.id })
    const { worker: other } = await peer.startTask({
      key: 'usage-peer',
      harness: 'codex',
    })
    expect(other.id).toBe(worker.id)
    const recorded = othrys.codex.context.used
    await contextReported({
      titan: peer,
      key: 'usage-peer',
      what: 'the peer context before compaction',
      check: ({ context }) => context.used === recorded,
    })
    const sourceTask = await source.task({ key: 'usage-source' })
    const log = prepareWorkerLogFile({ taskId: sourceTask.id })
    othrys.codex.plan({
      titan: source.id,
      match: ({ text }) => text.includes('isolated usage turn'),
      compactTo: 9000,
      beforeStop: () => appendFileSync(
        log,
        'waiting: Waiting for the next usage instruction\n',
      ),
    })
    await reply({
      titan: source,
      key: 'usage-source',
      text: 'isolated usage turn',
    })
    await contextReported({
      titan: source,
      key: 'usage-source',
      what: 'the source compacted context',
      check: ({ context }) => context.used === 9000,
    })
    expect((await peer.owner({
      args: [
        'titan',
        'usage',
        '--task',
        'usage-peer',
      ],
    })).context.used).toBe(recorded)
    const task = await source.task({ key: 'usage-source' })
    const collision = await source.ownerRefused({
      args: [
        'task',
        'move',
        task.id,
        '--to-titan',
        peer.id,
      ],
    })
    expect(collision.code).toBe('SESSION_CONFLICT')
    expect(worker.closed).toBe(false)
    expect(other.closed).toBe(false)
    await source.owner({
      args: [
        'task',
        'move',
        task.id,
        '--to-titan',
        destination.id,
      ],
    })
    await contextReported({
      titan: destination,
      key: task.id,
      what: 'the moved context before another native report',
      check: ({ context }) => context.used === 9000,
    })
    await source.owner({
      args: [
        'titan',
        'remove',
        source.id,
      ],
    })
    expect((await destination.owner({
      args: [
        'titan',
        'usage',
        '--task',
        task.id,
      ],
    })).context.used).toBe(9000)
    expect((await peer.owner({
      args: [
        'titan',
        'usage',
        '--task',
        'usage-peer',
      ],
    })).context.used).toBe(recorded)
  },
)

test(
  'a queued tool update follows a busy native worker across Titan moves',
  async () => {
    const source = await othrys.titan()
    const middle = await othrys.titan()
    const target = await othrys.titan()
    const key = 'moving-tools'
    const { worker } = await source.startTask({ key })
    const task = await source.task({ key })
    const held = othrys.claude.plan({
      titan: source.id,
      match: ({ text }) => text.includes('pending tools turn'),
      partial: 'Still working before tool refresh',
      hold: true,
    })
    onTestFinished(() => held.release())
    await reply({
      titan: source,
      key,
      text: 'pending tools turn',
    })
    await until({
      what: 'the busy native turn before moving',
      check: () => worker.received.some(text => text.includes('pending tools turn')),
    })
    await source.owner({
      args: [
        'task',
        'move',
        task.id,
        '--to-titan',
        middle.id,
      ],
    })
    await source.owner({
      args: [
        'titan',
        'remove',
        source.id,
      ],
    })
    await middle.owner({
      args: [
        'task',
        'tools',
        task.id,
        '--grant',
        'browser',
      ],
    })
    expect((await middle.owner({
      args: [
        'task',
        'tools',
        task.id,
      ],
    })).selection).toBe('pending')
    expect(worker.closed).toBe(false)
    await middle.owner({
      args: [
        'task',
        'move',
        task.id,
        '--to-titan',
        target.id,
      ],
    })
    await middle.owner({
      args: [
        'titan',
        'remove',
        middle.id,
      ],
    })
    expect(worker.closed).toBe(false)
    held.release()
    await until({
      what: 'the queued tools to apply on the final Titan',
      check: async () => (await target.owner({
        args: [
          'task',
          'tools',
          task.id,
        ],
      })).selection === 'applied',
    })
    const resumed = await until({
      what: 'the same native session to resume with the destination scope',
      check: () => othrys.claude.sessions.find(session => session.id === worker.id
        && session.resumed && session.env.OTHRYS_TITAN === target.id),
    })
    expect(resumed.closed).toBe(false)
    expect((await target.task({ key: task.id })).worker).toBe(`claude-code:${worker.id}`)
  },
)

test(
  'a native worker settles provider startup before its task can move',
  async () => {
    const source = await othrys.titan()
    const target = await othrys.titan()
    const created = await source.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--title',
        'Starting native worker',
        '--folder',
        source.folder({ name: 'starting-native-worker' }),
      ],
    })
    const task = created.card.id as string
    const held = othrys.codex.holdStart({ task })
    const pending = source.owner({
      args: [
        'task',
        'start',
        task,
        '--harness',
        'codex',
      ],
    })
    onTestFinished(async () => {
      held.release()
      await Promise.allSettled([pending])
    })
    await until({
      what: 'the provider to wait during startup',
      check: held.entered,
    })
    await source.ownerRefused({
      args: [
        'task',
        'move',
        task,
        '--to-titan',
        target.id,
      ],
    })
    expect((await source.owner({
      args: [
        'task',
        'show',
        task,
        '--full',
      ],
    })).task.id).toBe(task)
    held.release()
    const started = await pending
    const worker = await source.agent({ cwd: started.agent.folder })
    await source.owner({
      args: [
        'task',
        'move',
        task,
        '--to-titan',
        target.id,
      ],
    })
    expect((await target.task({ key: task })).worker).toBe(`codex:${worker.id}`)
    expect(worker.closed).toBe(false)
  },
)

test(
  'othrys task hide stops the running worker, and othrys task unhide returns the card without starting work, even after a restart',
  async () => {
    const titan = await othrys.titan()
    const folder = titan.folder({ name: 'shelved' })
    await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--title',
        'Shelved work',
        '--key',
        'shelved',
        '--folder',
        folder,
      ],
    })
    othrys.claude.plan({
      titan: titan.id,
      match: ({ text }) => text.includes('<othrys-worker'),
      reply: 'Shelved work finished.',
      partial: 'Shelved',
      hold: true,
    })
    await titan.owner({
      args: [
        'task',
        'start',
        'shelved',
      ],
    })
    const worker = await titan.agent({ cwd: folder })

    const cli = async ({ action }: { action: string }) => {
      const run = await runOthrys({
        args: [
          'task',
          action,
          'shelved',
          '--titan',
          titan.id,
        ],
        env: { ...process.env },
      })
      expect(run.stderr).toBe('')
      expect(run.status).toBe(0)
    }

    await cli({ action: 'hide' })
    const { id } = await titan.task({ key: 'shelved' })
    const hidden = () => loadTitan({ titanId: titan.id }).state.cards[id]?.hidden
    expect(hidden()).toBe(true)
    await until({
      what: 'the hidden task\'s worker to close',
      check: () => worker.closed,
    })

    await cli({ action: 'unhide' })
    expect(hidden()).toBe(false)
    await othrys.restart({ restored: titan })
    expect(othrys.claude.sessions.filter(session => session.cwd === folder)).toEqual([worker])
  },
)

async function createdTask({
  titan,
  key,
}: {
  titan: Titan
  key: string
}) {
  const folder = titan.folder({ name: key })
  const created = await titan.owner({
    args: [
      'task',
      'create',
      '--no-start',
      '--title',
      key,
      '--key',
      key,
      '--folder',
      folder,
    ],
  })

  return {
    folder,
    task: created.card.id as string,
  }
}

test(
  'a worker start needs a known level, runs at the level\'s effort and the card shows the pick',
  async () => {
    const titan = await othrys.titan()
    const {
      folder,
      task,
    } = await createdTask({
      titan,
      key: 'leveled',
    })

    const missing = await titan.ownerRefused({
      args: [
        'task',
        'start',
        'leveled',
        '--via',
        'othrys',
      ],
    })
    expect(missing.code).toBe('VALIDATION_ERROR')
    expect(missing.help?.join(' ')).toContain('--level simple, medium, hard, premium')

    const unknown = await titan.ownerRefused({
      args: [
        'task',
        'start',
        'leveled',
        '--level',
        'extreme',
      ],
    })
    expect(unknown.code).toBe('NOT_FOUND')

    for (const level of [
      'simple',
      'medium',
      'hard',
    ]) {
      expect(unknown.help?.join(' ')).toContain(level)
    }

    const unknownWithHarness = await titan.ownerRefused({
      args: [
        'task',
        'start',
        'leveled',
        '--level',
        'extreme',
        '--harness',
        'claude',
      ],
    })
    expect(unknownWithHarness.code).toBe('NOT_FOUND')
    expect(othrys.claude.sessions.some(session => session.cwd === folder)).toBe(false)

    await titan.owner({
      args: [
        'task',
        'start',
        'leveled',
        '--level',
        'hard',
      ],
    })
    await titan.agent({ cwd: folder })
    await until({
      what: 'the card to show the dispatch',
      check: () => taskStateText({ task }).includes('agent: harness default model, effort medium, account claude:test, level hard'),
    })
    const activityPath = join(
      taskFolder({ task }),
      'activity.log',
    )
    await until({
      what: 'the session record to name the effort',
      check: () => existsSync(activityPath) && readFileSync(
        activityPath,
        'utf8',
      ).trimEnd()
        .split('\n')
        .some(line => JSON.parse(line).event.data.run?.effort === 'medium'),
    })
  },
)

test(
  'a level starts a model with quota left, and the card names the account that had none',
  async () => {
    const titan = await othrys.titan()
    const levels = savedSettings().dispatch.levels
    const root = join(
      process.env.TMPDIR!,
      'othrys-run',
    )
    const claude = join(
      root,
      'claude-login',
    )
    const codex = join(
      root,
      'codex-login',
    )
    onTestFinished(() => {
      for (const login of [
        claude,
        codex,
      ]) {
        rmSync(
          join(
            login,
            'answer.json',
          ),
          { force: true },
        )
      }

      removeScratch({
        path: join(
          othrysHome(),
          'runtime',
          'quota',
        ),
      })
      editSettings({
        change: ({ document }) => {
          document.dispatch.levels = levels
        },
      })
    })
    editSettings({
      change: ({ document }) => {
        document.dispatch.levels = {
          ...levels,
          hard: {
            when: 'hard work',
            effort: 'medium',
            models: [
              { harness: 'claude' },
              { harness: 'codex' },
            ],
          },
        }
      },
    })
    answerQuota({
      login: claude,
      answer: 'spent',
    })
    answerQuota({
      login: codex,
      answer: 'codex-week',
    })

    const next = await createdTask({
      titan,
      key: 'next-model',
    })
    await titan.owner({
      args: [
        'task',
        'start',
        'next-model',
        '--level',
        'hard',
      ],
    })
    expect((await titan.agent({ cwd: next.folder })).provider).toBe('codex')
    await until({
      what: 'the card to name the account that had no quota',
      check: () => taskStateText({ task: next.task }).includes('skipped: claude:test (quota exhausted)'),
    })
  },
)

test(
  'a Titan blocks every account it does not list, and the card says which allowed login was skipped',
  async () => {
    const titan = await othrys.titan()
    const spent = join(
      process.env.TMPDIR!,
      'othrys-run',
      'claude-other',
    )
    mkdirSync(spent)
    const own = join(
      process.env.TMPDIR!,
      'othrys-run',
      'claude-own',
    )
    mkdirSync(own)

    for (const [
      name,
      folder,
    ] of [
        [
          'claude:other',
          spent,
        ],
        [
          'claude:own',
          own,
        ],
      ]) {
      await titan.owner({
        args: [
          'account',
          'set',
          name!,
          '--provider',
          'claude',
          '--folder',
          folder!,
        ],
      })
    }

    try {
      limitAccounts({ accounts: ['codex:test'] })
      const blocked = await createdTask({
        titan,
        key: 'blocked',
      })
      const refused = await titan.ownerRefused({
        args: [
          'task',
          'start',
          'blocked',
          '--level',
          'medium',
        ],
      })
      expect(refused.code).toBe('ACCOUNT_NOT_ALLOWED')
      expect(othrys.claude.sessions.some(session => session.cwd === blocked.folder)).toBe(false)

      limitAccounts({ accounts: ['claude:own'] })
      const allowed = await createdTask({
        titan,
        key: 'allowed',
      })
      await titan.owner({
        args: [
          'task',
          'start',
          'allowed',
          '--level',
          'medium',
        ],
      })
      expect((await titan.agent({ cwd: allowed.folder })).env.CLAUDE_CONFIG_DIR).toBe(own)

      const named = await createdTask({
        titan,
        key: 'named',
      })
      const outside = await titan.ownerRefused({
        args: [
          'task',
          'start',
          'named',
          '--account',
          'claude:other',
        ],
      })
      expect(outside.code).toBe('ACCOUNT_NOT_ALLOWED')
      expect(othrys.claude.sessions.some(session => session.cwd === named.folder)).toBe(false)

      limitAccounts({
        accounts: [
          'claude:other',
          'claude:own',
        ],
      })
      loginClis()
      writeFileSync(
        join(
          spent,
          'signed-out',
        ),
        '',
      )
      const levelStart = [
        'task',
        'start',
        'named',
        '--level',
        'medium',
      ]
      await titan.owner({ args: levelStart })
      await until({
        what: 'the next allowed login to start after a signed-out login',
        check: () => taskStateText({ task: named.task }).includes('skipped: claude:other (signed out)'),
      })
    } finally {
      limitAccounts({})

      for (const name of [
        'claude:other',
        'claude:own',
      ]) {
        await titan.owner({
          args: [
            'account',
            'remove',
            name,
          ],
        })
      }

      rmSync(
        own,
        {
          recursive: true,
          force: true,
        },
      )
    }
  },
)

test(
  'an account quota-axi cannot read ranks on its last readable quota, and a kept exhausted reading still skips it',
  async () => {
    const titan = await othrys.titan()
    const login = join(
      process.env.TMPDIR!,
      'othrys-run',
      'claude-login',
    )
    const mark = ({
      name,
      text,
    }: {
      name: string
      text?: string
    }) => text === undefined
      ? rmSync(
        join(
          login,
          name,
        ),
        { force: true },
      )
      : writeFileSync(
        join(
          login,
          name,
        ),
        text,
      )
    onTestFinished(() => {
      for (const name of [
        'percent',
        'unreadable',
        'unknown',
      ]) {
        mark({ name })
      }

      removeScratch({
        path: join(
          othrysHome(),
          'runtime',
          'quota',
        ),
      })
    })

    const start = async ({ key }: { key: string }) => {
      const made = await createdTask({
        titan,
        key,
      })

      return {
        ...made,
        args: [
          'task',
          'start',
          key,
          '--level',
          'medium',
        ],
      }
    }

    mark({
      name: 'percent',
      text: '60',
    })
    await titan.owner({ args: (await start({ key: 'readable' })).args })

    mark({
      name: 'percent',
    })
    mark({
      name: 'unreadable',
      text: '',
    })
    const kept = await start({ key: 'kept' })
    await titan.owner({ args: kept.args })
    await until({
      what: 'the card to say the last good reading was used',
      check: () => taskStateText({ task: kept.task }).includes('last good reading used: claude:test read '),
    })

    mark({
      name: 'unreadable',
    })
    mark({
      name: 'percent',
      text: '0',
    })
    const outOfQuota = await start({ key: 'spent' })
    await titan.owner({ args: outOfQuota.args })
    await until({
      what: 'the card to warn that the only account read as out of quota',
      check: () => taskStateText({ task: outOfQuota.task }).includes('warnings: claude:test reads as out of quota; started anyway'),
    })
    mark({
      name: 'percent',
    })
    mark({
      name: 'unknown',
      text: '',
    })
    const unknown = await start({ key: 'unknown-quota' })
    await titan.owner({ args: unknown.args })
    await until({
      what: 'the card to warn about the unknown reading',
      check: () => taskStateText({ task: unknown.task }).includes('warnings: claude:test reads as out of quota; started anyway'),
    })
    mark({ name: 'unknown' })
    mark({
      name: 'unreadable',
      text: '',
    })
    const stillSpent = await start({ key: 'still-spent' })
    await titan.owner({ args: stillSpent.args })
    await until({
      what: 'the card to warn and name the last good reading it went by',
      check: () => {
        const text = taskStateText({ task: stillSpent.task })

        return text.includes('warnings: claude:test reads as out of quota; started anyway')
          && text.includes('last good reading used: claude:test read ')
      },
    })
  },
)

test(
  'a start whose account the Titan stopped allowing while its quota was being read is refused at launch',
  async () => {
    const titan = await othrys.titan()
    const login = join(
      process.env.TMPDIR!,
      'othrys-run',
      'claude-login',
    )
    onTestFinished(() => {
      for (const name of [
        'hold',
        'held',
      ]) {
        rmSync(
          join(
            login,
            name,
          ),
          { force: true },
        )
      }

      limitAccounts({})
    })
    const pending = await createdTask({
      titan,
      key: 'pending-use',
    })
    writeFileSync(
      join(
        login,
        'hold',
      ),
      '',
    )
    const started = titan.ownerRefused({
      args: [
        'task',
        'start',
        'pending-use',
        '--level',
        'medium',
      ],
    })
    await until({
      what: 'the quota read to be held',
      check: () => existsSync(join(
        login,
        'held',
      )),
    })
    limitAccounts({ accounts: ['codex:test'] })
    rmSync(join(
      login,
      'hold',
    ))
    expect((await started).code).toBe('ACCOUNT_NOT_ALLOWED')
    expect(othrys.claude.sessions.some(session => session.cwd === pending.folder)).toBe(false)
  },
)

test(
  'a premium start needs no quote, and the card records the owner\'s words when given',
  async () => {
    const titan = await othrys.titan()
    const plain = await createdTask({
      titan,
      key: 'premium-plain',
    })
    await titan.owner({
      args: [
        'task',
        'start',
        'premium-plain',
        '--level',
        'premium',
      ],
    })
    await titan.agent({ cwd: plain.folder })
    const premium = await createdTask({
      titan,
      key: 'premium-start',
    })

    await titan.owner({
      args: [
        'task',
        'start',
        'premium-start',
        '--level',
        'premium',
        '--ask',
        'Use the best model for this one',
      ],
    })
    await titan.agent({ cwd: premium.folder })
    await until({
      what: 'the card to quote the owner',
      check: () => taskStateText({ task: premium.task }).includes('owner quote: Use the best model for this one'),
    })
  },
)

test(
  'a model with no named account starts only on an account of its Titan, and starts nothing when the Titan has none for it',
  async () => {
    const titan = await othrys.titan()
    const work = mkdtempSync(join(
      tmpdir(),
      'claude-work-',
    ))
    await titan.owner({
      args: [
        'account',
        'set',
        'claude:work',
        '--provider',
        'claude',
        '--folder',
        work,
      ],
    })
    const own = join(
      process.env.TMPDIR!,
      'othrys-run',
      'claude-login',
    )
    const spent = join(
      own,
      'exhausted',
    )
    writeFileSync(
      spent,
      '',
    )
    limitAccounts({ accounts: ['claude:test'] })
    onTestFinished(async () => {
      rmSync(
        spent,
        { force: true },
      )
      limitAccounts({})
      await titan.owner({
        args: [
          'account',
          'remove',
          'claude:work',
        ],
      })
      rmSync(
        work,
        {
          recursive: true,
          force: true,
        },
      )
    })
    const onWork = () => othrys.claude.sessions
      .filter(session => session.env.CLAUDE_CONFIG_DIR === work)

    const listed = await createdTask({
      titan,
      key: 'listed-spent',
    })
    await titan.owner({
      args: [
        'task',
        'start',
        'listed-spent',
        '--level',
        'medium',
      ],
    })
    expect((await titan.agent({ cwd: listed.folder })).env.CLAUDE_CONFIG_DIR).toBe(own)

    limitAccounts({ accounts: ['codex:test'] })
    const unlisted = await createdTask({
      titan,
      key: 'unlisted',
    })
    const refused = await titan.ownerRefused({
      args: [
        'task',
        'start',
        'unlisted',
        '--harness',
        'claude',
      ],
    })
    expect(refused.code).toBe('ACCOUNT_NOT_ALLOWED')
    expect(othrys.claude.sessions.some(session => session.cwd === unlisted.folder)).toBe(false)
    expect(onWork()).toEqual([])
  },
)

test(
  'an account that reads as signed out still starts with a warning, and a real sign-in failure reaches the card once',
  async () => {
    const titan = await othrys.titan()
    loginClis()
    const login = mkdtempSync(join(
      tmpdir(),
      'claude-reads-signed-out-',
    ))
    writeFileSync(
      join(
        login,
        'signed-out',
      ),
      '',
    )
    await titan.owner({
      args: [
        'account',
        'set',
        'claude:gone',
        '--provider',
        'claude',
        '--folder',
        login,
      ],
    })
    onTestFinished(async () => {
      limitAccounts({})
      await titan.owner({
        args: [
          'account',
          'remove',
          'claude:gone',
        ],
      })
      rmSync(
        login,
        {
          recursive: true,
          force: true,
        },
      )
    })

    const created = async ({ key }: { key: string }) => {
      const folder = titan.folder({ name: key })
      const made = await titan.owner({
        args: [
          'task',
          'create',
          '--no-start',
          '--title',
          key,
          '--key',
          key,
          '--brief',
          `Sign-in check ${key}`,
          '--folder',
          folder,
        ],
      })

      return {
        folder,
        task: made.card.id as string,
      }
    }

    const warned = 'warnings: claude:gone reads as signed out; started anyway'

    const named = await created({ key: 'named-gone' })
    await titan.owner({
      args: [
        'task',
        'start',
        'named-gone',
        '--account',
        'claude:gone',
      ],
    })
    expect((await titan.agent({ cwd: named.folder })).env.CLAUDE_CONFIG_DIR).toBe(login)
    await until({
      what: 'the named start to carry the warning',
      check: () => taskStateText({ task: named.task }).includes(warned),
    })

    limitAccounts({ accounts: ['claude:gone'] })
    const error = 'Not logged in · Please run /login'
    othrys.claude.plan({
      titan: titan.id,
      match: ({ text }) => text.includes('Sign-in check only-gone'),
      claudeTurnError: error,
    })
    const only = await created({ key: 'only-gone' })
    await titan.owner({
      args: [
        'task',
        'start',
        'only-gone',
        '--level',
        'medium',
      ],
    })
    await until({
      what: 'the level start to carry the warning',
      check: () => taskStateText({ task: only.task }).includes(warned),
    })

    const activity = join(
      taskFolder({ task: only.task }),
      'activity.log',
    )
    const failures = () => (existsSync(activity) ? readFileSync(
      activity,
      'utf8',
    ) : '')
      .trim()
      .split('\n')
      .filter(Boolean)
      .map(line => JSON.parse(line) as {
        id?: string
        event?: { type?: string }
      })
      .filter(entry => entry.event?.type === 'session.observed' && entry.id?.endsWith(':failed'))

    await until({
      what: 'the sign-in failure to reach the card',
      check: () => failures().length > 0,
    })
    expect(failures()).toHaveLength(1)
    expect(othrys.claude.sessions.filter(session => session.cwd === only.folder)).toHaveLength(1)
  },
)

test(
  'a worker whose turn failed or whose agent died reads stopped, also after a restart, and its task.json does not say it works',
  async () => {
    const titan = await othrys.titan()
    const { task } = await createdTask({
      titan,
      key: 'failed-turn',
    })
    othrys.claude.plan({
      titan: titan.id,
      match: ({ text }) => text.includes(task),
      claudeTurnError: 'API Error: 529 Overloaded',
    })
    await titan.owner({
      args: [
        'task',
        'start',
        task,
        '--level',
        'medium',
      ],
    })
    const status = async () => (await titan.task({ key: task })).status
    await until({
      what: 'the failed turn to end the worker',
      check: async () => await status() === 'stopped',
    })
    const taskJson = () => JSON.parse(readFileSync(
      join(
        taskFolder({ task }),
        'task.json',
      ),
      'utf8',
    )).status
    await until({
      what: 'task.json to follow',
      check: () => taskJson() === 'waiting',
    })

    await othrys.restart({ restored: titan })
    expect(await status()).toBe('stopped')
    expect(taskJson()).toBe('waiting')

    const activity = join(
      taskFolder({ task }),
      'activity.log',
    )
    await othrys.restart({
      restored: titan,
      whileStopped: () => {
        writeFileSync(
          activity,
          readFileSync(
            activity,
            'utf8',
          ).replaceAll(
            ':failed"',
            ':died"',
          ),
        )
      },
    })
    expect(await status()).toBe('stopped')
  },
)

test(
  'a model no catalog lists starts with a warning on a named harness, and is refused only when no agent is named',
  async () => {
    const titan = await othrys.titan()
    const task = await createdTask({
      titan,
      key: 'unlisted-model',
    })
    const refused = await titan.ownerRefused({
      args: [
        'task',
        'start',
        'unlisted-model',
        '--model',
        'claude-made-up-model',
      ],
    })
    expect(refused.code).toBe('VALIDATION_ERROR')
    expect(refused.error).toContain('cannot tell which agent runs it')
    expect(othrys.claude.sessions.some(session => session.cwd === task.folder)).toBe(false)

    await titan.owner({
      args: [
        'task',
        'start',
        'unlisted-model',
        '--harness',
        'claude',
        '--model',
        'claude-made-up-model',
      ],
    })
    await titan.agent({ cwd: task.folder })
    await until({
      what: 'the card to warn about the unlisted model',
      check: () => taskStateText({ task: task.task })
        .includes('warnings: claude · claude-made-up-model is not in the model catalog; started anyway'),
    })
  },
)
