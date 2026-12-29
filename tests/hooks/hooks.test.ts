// Runs for: apps/hook, apps/server/agents, apps/server/hooks, apps/server/setup, apps/server/setup/integrations-cli.ts, scripts/hook, setup, skills
// Holds: outside sessions reporting through the installed hook, with the server up or down.
import { tmpdir } from 'node:os'
import { base as eventBase } from '#cli/command-meta.ts'
import { withWriter } from '#store/writer.ts'
import { applyDecision } from '#store/decision.ts'
import { decideSessionFacts } from '#workers/session-facts.ts'
import { socketPath } from '#app/server-state.ts'
import * as ingest from '#hooks/ingest.ts'
import { terminalNotice } from '#hooks/terminal.ts'
import * as installation from '#store/installation.ts'
import type { TerminalRoute } from '#messages/reply-route.ts'
import * as transcriptReader from '#agents/transcript-read.ts'
import { flushLogs } from '#diagnostics/diagnostics.ts'
import { logFiles } from '#diagnostics/log-files.ts'
import { execFileSync, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { syncBuiltinESMExports } from 'node:module'
import fs, { chmodSync, cpSync, existsSync, lstatSync, symlinkSync, mkdirSync, mkdtempSync, rmSync, readdirSync, readFileSync, renameSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeAll, expect, onTestFinished, test, vi } from 'vitest'
import { parsed, operation, othrys as runOthrys, startOthrys, until, type Othrys } from '../setup/othrys.ts'
import { missingQuotaTool, oldQuotaTool } from '../setup/quota.ts'
import { git } from '../setup/upgrade.ts'
import { removeScratch } from '../setup/scratch.ts'

const INSTALLATION = join(
  import.meta.dirname,
  '..',
  '..',
)
const SUMMARY = join(
  INSTALLATION,
  'dist',
  'setup',
  'hook-context.js',
)
const HOOK = join(
  INSTALLATION,
  'dist',
  'hook-program',
  `${process.platform}-${process.arch}`,
  'othrys-hook',
)
// A hook that has not ended by itself after this long is stuck; the test then stops it and fails. It is no speed target.
const HOOK_STUCK_MS = 30_000
const LARGE_PROMPT_BYTES = 1024 * 1024

let othrys: Othrys

beforeAll(async () => {
  othrys = await startOthrys()
})

// The installed hook as Claude Code runs it: from the session's folder, with the event's payload on stdin.
const hook = ({
  event,
  payload,
  command,
  timeoutMs = HOOK_STUCK_MS,
  env = process.env,
  damaged = false,
}: {
  event: string
  command?: string
  timeoutMs?: number
  damaged?: boolean
  payload: Record<string, unknown> & { cwd: string }
  env?: NodeJS.ProcessEnv
}) => new Promise<{
  status: number | null
  stdout: string
  // Whether the hook ended by itself instead of being stopped as stuck.
  ended: boolean
}>((
  resolve,
  reject,
) => {
  mkdirSync(
    payload.cwd,
    { recursive: true },
  )
  let ended = true
  const child = spawn(
    command ? 'sh' : HOOK,
    command ? [
      '-c',
      command,
    ] : [
      'claude',
      event,
      INSTALLATION,
    ],
    {
      cwd: payload.cwd,
      env,
      detached: true,
    },
  )
  const stuck = setTimeout(
    () => {
      ended = false
      process.kill(
        -child.pid!,
        'SIGKILL',
      )
    },
    timeoutMs,
  )
  let stdout = ''
  child.stdout.on(
    'data',
    data => stdout += String(data),
  )
  child.once(
    'close',
    status => {
      clearTimeout(stuck)
      resolve({
        status,
        stdout,
        ended,
      })
    },
  )
  child.stdin.on(
    'error',
    (error: NodeJS.ErrnoException) => {
      const closedUnread = damaged && error.code === 'EPIPE'

      if (!closedUnread) {
        reject(error)
      }
    },
  )
  child.stdin.end(JSON.stringify({
    hook_event_name: event,
    ...payload,
  }))
})

const sessionFacts = async ({
  session,
  titan = 'default',
}: {
  session: string
  titan?: string
}) => {
  const shown = await operation({
    args: [
      'task',
      'sessions',
      '--full',
      '--titan',
      titan,
    ],
    env: process.env,
  })

  if (shown.status !== 0) {
    return undefined
  }

  return parsed(shown).sessions.find((facts: { agent: { sessionId: string } }) =>
    facts.agent.sessionId === session)
}

test(
  'outside terminal notices wait through native prompts and deliver after idle without changing hosted activity',
  async () => {
    const titan = await othrys.titan()
    await titan.owner({
      args: [
        'task',
        'create',
        '--key',
        'prompt-notice',
        '--title',
        'Prompt notice',
        '--no-start',
      ],
    })
    const task = await titan.task({ key: 'prompt-notice' })
    const cwd = titan.folder({ name: 'external-prompt' })
    const env = {
      ...process.env,
      OTHRYS_TITAN: titan.id,
      OTHRYS_TASK: task.id,
    }
    const payload = {
      session_id: 'external-prompt',
      cwd,
    }
    await hook({
      event: 'Notification',
      payload: {
        ...payload,
        notification_type: 'idle_prompt',
      },
      env,
    })
    await until({
      what: 'the outside session to start idle',
      check: async () => (await sessionFacts({
        session: payload.session_id,
        titan: titan.id,
      }))?.activity === 'finished',
    })
    const route: TerminalRoute = {
      kind: 'tmux',
      socket: '/tmp/othrys-prompt-test',
      pane: '%99',
      tty: '/dev/ttys99999',
      pid: 99999,
    }
    const execute: NonNullable<Parameters<typeof terminalNotice>[0]['execute']> = async ({
      command,
      args,
    }) => ({
      status: 0,
      stdout: command === 'ps' ? 'ttys99999\n'
        : args.includes('display-message') ? '/dev/ttys99999\t0\n' : '❯\n',
      stderr: '',
    })
    const send = vi.fn(async ({ text }: { text: string }) => ({
      state: 'delivered' as const,
      detail: text,
    }))

    const notice = async () => {
      const shown = await titan.owner({
        args: [
          'task',
          'show',
          task.id,
          '--full',
        ],
      })

      return terminalNotice({
        route,
        text: 'New task instructions are ready',
        card: shown.task,
        execute,
        send,
      })
    }

    for (const notificationType of [
      'permission_prompt',
      'agent_needs_input',
      'elicitation_dialog',
      'elicitation_url_dialog',
    ]) {
      send.mockClear()
      await hook({
        event: 'Notification',
        payload: {
          ...payload,
          notification_type: notificationType,
        },
        env,
      })
      await until({
        what: 'the native prompt to keep the outside session busy',
        check: async () => (await sessionFacts({
          session: payload.session_id,
          titan: titan.id,
        }))?.activity === 'working',
      })
      expect(await notice()).toMatchObject({
        result: 'deferred',
        busy: true,
      })
      expect(send).not.toHaveBeenCalled()

      await hook({
        event: 'Notification',
        payload: {
          ...payload,
          notification_type: 'idle_prompt',
        },
        env,
      })
      await until({
        what: 'the outside session to return to an idle composer',
        check: async () => (await sessionFacts({
          session: payload.session_id,
          titan: titan.id,
        }))?.activity === 'finished',
      })
      expect(await notice()).toMatchObject({ result: 'delivered' })
      expect(send).toHaveBeenCalledExactlyOnceWith({
        route,
        text: 'New task instructions are ready',
      })
    }

    const { worker } = await titan.startTask({ key: 'hosted-prompt' })
    const hostedTask = await titan.task({ key: 'hosted-prompt' })
    await until({
      what: 'the hosted worker turn to finish',
      check: () => worker.answered === 1,
    })
    await hook({
      event: 'Notification',
      payload: {
        session_id: worker.id,
        cwd: worker.cwd,
        notification_type: 'permission_prompt',
      },
      env: {
        ...process.env,
        OTHRYS_TITAN: titan.id,
        OTHRYS_TASK: hostedTask.id,
      },
    })
    const hosted = await until({
      what: 'the hosted hook observation to be read',
      check: async () => {
        const facts = await sessionFacts({
          session: worker.id,
          titan: titan.id,
        })

        return facts?.sourceRefs.some((source: { adapter: string }) => source.adapter === 'hooks') && facts
      },
    })
    expect(hosted.activity).toBe('finished')
    expect(hosted.agent.host).toBe('othrys')
  },
)

test(
  'outside hooks keep facts without an implicit card, and the assigned chat shows its typed prompt without a steering notice',
  async () => {
    const titan = await othrys.titan()
    const beforeTasks = parsed(await operation({
      args: [
        'task',
        'list',
        '--titan',
        'default',
      ],
      env: process.env,
    })).tasks
    const cwd = join(
      process.env.TMPDIR!,
      'outside',
    )
    const base = {
      session_id: 'outside-1',
      cwd,
      transcript_path: join(
        cwd,
        'transcript.jsonl',
      ),
    }

    const userLine = ({ content }: { content: string }) => `${JSON.stringify({
      type: 'user',
      timestamp: new Date().toISOString(),
      message: {
        role: 'user',
        content,
      },
    })}\n`
    mkdirSync(
      cwd,
      { recursive: true },
    )
    writeFileSync(
      base.transcript_path,
      [
        userLine({ content: 'Fix the flaky login test' }),
        userLine({ content: `New instructions for task outside, in order (Othrys inbox IDs ["earlier"]):\n\n${'Keep the retry loop bounded. '.repeat(60)}` }),
      ].join(''),
    )
    const terminalEnv = {
      ...process.env,
      TMUX: '/tmp/othrys-hook-tmux,123,0',
      TMUX_PANE: '%7',
      HERDR_SESSION: 'hook-session',
      HERDR_PANE_ID: 'hook-pane',
    }
    const runs = [
      await hook({
        event: 'SessionStart',
        env: terminalEnv,
        payload: {
          ...base,
          source: 'startup',
        },
      }),
    ]
    const started = await until({
      what: 'SessionStart pane facts',
      check: () => sessionFacts({ session: 'outside-1' }),
    })
    expect(started.terminal).toMatchObject({
      tmux: '/tmp/othrys-hook-tmux',
      tmuxPane: '%7',
      herdrSession: 'hook-session',
      herdrPane: 'hook-pane',
    })
    const sourceLog = join(
      process.env.OTHRYS_HOME!,
      'titans',
      'default',
      'titan.log',
    )
    const firstBinding = readFileSync(
      sourceLog,
      'utf8',
    )
    runs.push(await hook({
      event: 'UserPromptSubmit',
      env: {
        ...terminalEnv,
        TMUX_PANE: '%8',
        HERDR_PANE_ID: 'prompt-pane',
      },
      payload: {
        ...base,
        prompt: 'Fix the flaky login test\nwith more detail below',
      },
    }))
    const working = await until({
      what: 'the session facts',
      check: async () => {
        const facts = await sessionFacts({ session: 'outside-1' })

        return facts?.terminal?.tmuxPane === '%8' && facts?.terminal?.herdrPane === 'prompt-pane' && facts
      },
    })
    expect(readFileSync(
      sourceLog,
      'utf8',
    )).toBe(firstBinding)
    expect(working).toMatchObject({
      title: 'Fix the flaky login test',
      activity: 'working',
      terminal: {
        tmux: '/tmp/othrys-hook-tmux',
        tmuxPane: '%8',
        herdrSession: 'hook-session',
        herdrPane: 'prompt-pane',
      },
    })
    await withWriter({
      titanId: 'default',
      fn: ({ writer }) => applyDecision({
        writer,
        decision: {
          event: {
            ...eventBase({
              state: writer.state,
              cardId: 'legacy-hook-observation',
              meta: {
                at: new Date().toISOString(),
                actor: 'hook:claude',
                id: 'legacy-outside-observation',
              },
            }),
            type: 'task.edited',
            data: {
              key: 'claude:outside-1',
              agent: working.agent,
              terminal: { tty: '/dev/ttys99998' },
              settings: { fast: 'on' },
              activity: 'working',
              source: {
                adapter: 'hooks',
                instanceId: 'claude',
                objectId: 'outside-1',
                observedAt: new Date().toISOString(),
              },
            },
          },
        },
      }),
    })
    expect(await sessionFacts({ session: 'outside-1' })).toMatchObject({
      terminal: { tty: '/dev/ttys99998' },
      settings: { fast: 'true' },
    })
    await withWriter({
      titanId: 'default',
      fn: ({ writer }) => applyDecision({
        writer,
        decision: {
          event: {
            ...eventBase({
              state: writer.state,
              cardId: 'legacy-hook-observation',
              meta: {
                at: new Date().toISOString(),
                actor: 'hook:claude',
                id: 'legacy-outside-settings',
              },
            }),
            type: 'task.edited',
            data: {
              key: 'claude:outside-1',
              settings: {
                model: 'recorded-hook-model',
                fast: 'off',
              },
              source: {
                adapter: 'transcript',
                objectId: base.transcript_path,
                observedAt: new Date().toISOString(),
              },
            },
          },
        },
      }),
    })
    expect((await sessionFacts({ session: 'outside-1' })).settings).toMatchObject({
      model: 'recorded-hook-model',
      fast: 'false',
    })
    const allCards = parsed(await operation({
      args: [
        'page',
        '--hidden',
        '--full',
        '--titan',
        'default',
      ],
      env: process.env,
    })).page.cards
    expect(allCards).not.toHaveProperty('legacy-hook-observation')
    expect((await sessionFacts({ session: 'outside-1' })).title).toBe('Fix the flaky login test')
    const tasks = await operation({
      args: [
        'task',
        'list',
        '--titan',
        'default',
      ],
      env: process.env,
    })
    expect(parsed(tasks).tasks).toEqual(beforeTasks)
    const assignedTitan = await othrys.titan({
      id: 'default',
      create: false,
    })
    await assignedTitan.owner({
      args: [
        'task',
        'create',
        '--key',
        'outside-hook-chat',
        '--title',
        'Outside hook chat',
        '--no-start',
      ],
    })
    await assignedTitan.owner({
      args: [
        'push',
        '--key',
        'outside-1',
        '--file',
        '-',
      ],
      input: JSON.stringify({
        agent: working.agent,
        terminal: { tty: '/dev/ttys99999' },
      }),
    })
    await assignedTitan.owner({
      args: [
        'task',
        'attach',
        'outside-hook-chat',
        '--session',
        working.id,
      ],
    })
    const chat = await assignedTitan.owner({
      args: [
        'task',
        'chat',
        'outside-hook-chat',
      ],
    })
    expect((chat.thread.entries as {
      role: string
      text: string
    }[])
      .filter(entry => entry.role === 'user' || entry.role === 'You')
      .map(entry => entry.text)).toEqual(['Fix the flaky login test'])

    await assignedTitan.owner({
      args: [
        'task',
        'detach',
        'outside-hook-chat',
      ],
    })
    await titan.owner({
      args: [
        'settings',
        'set',
        '--json',
        '{"logs":"detailed"}',
      ],
    })

    runs.push(await hook({
      event: 'Stop',
      payload: base,
    }))
    await until({
      what: 'Stop to end the turn',
      check: async () => [
        'finished',
        'idle',
      ].includes((await sessionFacts({ session: 'outside-1' }))?.activity),
    })

    await flushLogs()
    const logs = logFiles().map(file => readFileSync(
      file.path,
      'utf8',
    ))
      .join('')

    expect(logs).not.toContain('Fix the flaky login test')
    expect(logs).not.toContain('with more detail below')

    for (const run of runs) {
      expect(run).toMatchObject({
        status: 0,
        stdout: '',
        ended: true,
      })
    }

    await hook({
      event: 'UserPromptSubmit',
      payload: {
        ...base,
        prompt: 'Resume the outside task',
      },
    })
    await until({
      what: 'the outside turn to start',
      check: async () => {
        const facts = await sessionFacts({ session: 'outside-1' })

        return facts?.activity === 'working' && facts
      },
    })
    const running = await sessionFacts({ session: 'outside-1' })
    const brokenTranscript = join(
      cwd,
      'unreadable-transcript',
    )
    mkdirSync(brokenTranscript)
    await hook({
      event: 'SessionStart',
      payload: {
        ...base,
        session_id: 'broken-transcript',
        transcript_path: brokenTranscript,
      },
    })
    await until({
      what: 'the unreadable transcript session to be registered',
      check: () => sessionFacts({ session: 'broken-transcript' }),
    })
    const settingsTranscript = join(
      cwd,
      'settings-only.jsonl',
    )
    await hook({
      event: 'SessionStart',
      payload: {
        ...base,
        session_id: 'settings-only',
        transcript_path: settingsTranscript,
      },
    })
    await until({
      what: 'settings-only session to be observed',
      check: () => sessionFacts({ session: 'settings-only' }),
    })
    const nextTurnAt = new Date(Date.parse(running.lastSeen) + 1).toISOString()
    const legacyAt = running.lastSeen.replace(
      /\.\d{3}Z$/,
      'Z',
    )
    const legacyTranscript = join(
      cwd,
      'legacy-clock.jsonl',
    )
    writeFileSync(
      join(
        process.env.OTHRYS_HOME!,
        'titans',
        'default',
        'spool',
        'legacy-clock.json',
      ),
      JSON.stringify({
        v: 1,
        id: 'legacy-clock',
        at: legacyAt,
        harness: 'claude',
        event: 'UserPromptSubmit',
        payload: {
          session_id: 'legacy-clock',
          cwd,
          prompt: 'Legacy clock',
          transcript_path: legacyTranscript,
        },
      }),
    )
    await until({
      what: 'legacy hook clock to be observed',
      check: async () => (await sessionFacts({ session: 'legacy-clock' }))?.activity === 'working',
    })
    await othrys.restart({
      whileStopped: () => {
        writeFileSync(
          settingsTranscript,
          `${JSON.stringify({
            type: 'assistant',
            timestamp: '2025-01-01T00:00:00.001Z',
            message: {
              stop_reason: 'end_turn',
              content: [],
            },
          })}\n`,
        )
        writeFileSync(
          legacyTranscript,
          `${JSON.stringify({
            type: 'assistant',
            timestamp: new Date(Date.parse(legacyAt) + 1).toISOString(),
            message: {
              stop_reason: 'end_turn',
              content: [
                {
                  type: 'text',
                  text: 'Legacy turn ended',
                },
              ],
            },
          })}\n`,
        )
        writeFileSync(
          base.transcript_path,
          `${JSON.stringify({
            type: 'assistant',
            timestamp: nextTurnAt,
            message: {
              stop_reason: 'end_turn',
              content: [
                {
                  type: 'text',
                  text: 'Completed while offline',
                },
              ],
            },
          })}\n${JSON.stringify({
            type: 'user',
            timestamp: nextTurnAt,
            message: {
              role: 'user',
              content: 'A second offline turn',
            },
          })}\n`,
        )
      },
    })
    const recovered = await sessionFacts({ session: 'outside-1' })
    expect(recovered.turnStartedAt).not.toBe(nextTurnAt)
    expect(await sessionFacts({ session: 'settings-only' })).toBeUndefined()
    expect(await sessionFacts({ session: 'legacy-clock' })).toBeUndefined()
    await othrys.restart()
    expect(await sessionFacts({ session: 'outside-1' })).toMatchObject(recovered)
    await hook({
      event: 'SessionEnd',
      payload: base,
    })
    await until({
      what: 'the outside session to end',
      check: async () => (await sessionFacts({ session: 'outside-1' }))?.activity === 'ended',
    })
  },
)

test(
  'session start prints the open tasks of the attached project holding the folder, except on resume, and nothing for any other folder',
  async () => {
    const project = join(
      process.env.TMPDIR!,
      'checkout',
    )
    git({
      cwd: process.env.TMPDIR!,
      args: [
        'init',
        '-q',
        '-b',
        'main',
        project,
      ],
    })
    writeFileSync(
      join(
        project,
        'README.md',
      ),
      'checkout\n',
    )

    for (const args of [
      [
        'project',
        'add',
        project,
      ],
      [
        'task',
        'create',
        '--no-start',
        '--title',
        'Speed up checkout',
        '--project',
        'checkout',
      ],
      [
        'task',
        'create',
        '--no-start',
        '--key',
        'merged-checkout',
        '--title',
        'Merged checkout Titan has not closed',
        '--project',
        'checkout',
      ],
      [
        'link',
        'merged-checkout',
        '--url',
        'https://github.com/example/checkout/pull/1',
        '--state',
        'merged',
      ],
      [
        'task',
        'create',
        '--no-start',
        '--key',
        'finished-checkout',
        '--title',
        'Finished checkout with a PR still open',
        '--project',
        'checkout',
      ],
      [
        'link',
        'finished-checkout',
        '--url',
        'https://github.com/example/checkout/pull/2',
        '--state',
        'open',
      ],
      [
        'outcome',
        'finished-checkout',
        'cancelled',
      ],
      [
        'task',
        'create',
        '--no-start',
        '--key',
        'hidden-checkout',
        '--title',
        'Hidden checkout',
        '--project',
        'checkout',
      ],
      [
        'task',
        'hide',
        'hidden-checkout',
      ],
    ]) {
      expect((await operation({
        args: [
          ...args,
          '--titan',
          'default',
        ],
        env: process.env,
      })).status).toBe(0)
    }

    mkdirSync(
      join(
        process.env.OTHRYS_HOME!,
        'titans',
        'default',
        'ideas',
        '.pending-task-XXXXXX',
      ),
      { recursive: true },
    )
    mkdirSync(
      join(
        process.env.OTHRYS_HOME!,
        'titans',
        'default',
        'ideas',
        'unpublished-task',
        'task.log',
      ),
      { recursive: true },
    )
    const runtimeBin = join(
      process.env.TMPDIR!,
      'bundled-runtime',
    )
    mkdirSync(runtimeBin)
    writeFileSync(
      join(
        runtimeBin,
        'node',
      ),
      '#!/bin/sh\nexit 79\n',
      { mode: 0o755 },
    )
    const runtimeEnv = {
      ...process.env,
      PATH: `${runtimeBin}:${process.env.PATH}`,
    }
    const installation = await runOthrys({
      args: [
        'setup',
        'hooks',
        '--harness',
        'claude',
        '--allow-custom-home',
        '--json',
      ],
      env: {
        ...runtimeEnv,
        ELECTRON_RUN_AS_NODE: '1',
      },
    })
    expect(installation.status).toBe(0)
    const installedHooks = JSON.parse(installation.stdout) as { hooks: { config: string }[] }
    const config = JSON.parse(readFileSync(
      installedHooks.hooks[0]!.config,
      'utf8',
    )) as {
      hooks: { SessionStart: { hooks: { command: string }[] }[] }
    }
    const installedCommand = config.hooks.SessionStart[0]!.hooks[0]!.command
    const inProject = await hook({
      command: installedCommand,
      env: runtimeEnv,
      event: 'SessionStart',
      payload: {
        session_id: 'inside-1',
        cwd: project,
        source: 'startup',
      },
    })
    expect(inProject.status).toBe(0)
    expect(inProject.stdout).toContain('Speed up checkout')
    expect(inProject.stdout).toContain('Merged checkout Titan has not closed')
    expect(inProject.stdout).not.toContain('Finished checkout with a PR still open')
    expect(inProject.stdout).not.toContain('Hidden checkout')

    const homeWithoutLogs = mkdtempSync(join(
      process.env.TMPDIR!,
      'without-logs-',
    ))
    onTestFinished(() => rmSync(
      homeWithoutLogs,
      {
        recursive: true,
        force: true,
      },
    ))

    for (const name of [
      'settings.json',
      'projects',
    ]) {
      cpSync(
        join(
          process.env.OTHRYS_HOME!,
          name,
        ),
        join(
          homeWithoutLogs,
          name,
        ),
        { recursive: true },
      )
    }

    for (const name of readdirSync(
      homeWithoutLogs,
      {
        recursive: true,
        encoding: 'utf8',
      },
    ).filter(name => name.endsWith('.log'))) {
      rmSync(join(
        homeWithoutLogs,
        name,
      ))
    }

    expect(execFileSync(
      'node',
      [
        SUMMARY,
        'default',
      ],
      {
        cwd: project,
        env: {
          ...process.env,
          OTHRYS_HOME: homeWithoutLogs,
        },
        encoding: 'utf8',
      },
    )).toContain('project checkout: 2 open tasks.')

    const resumed = await hook({
      command: installedCommand,
      env: runtimeEnv,
      event: 'SessionStart',
      payload: {
        session_id: 'inside-1',
        cwd: project,
        source: 'resume',
      },
    })
    expect(resumed).toMatchObject({
      status: 0,
      stdout: '',
    })

    for (const source of [
      'clear',
      'compact',
    ]) {
      const reset = await hook({
        event: 'SessionStart',
        payload: {
          session_id: 'inside-1',
          cwd: project,
          source,
          metadata: {source: 'resume'},
        },
      })
      expect(reset).toMatchObject({
        status: 0,
        stdout: inProject.stdout,
      })
    }

    const elsewhere = await hook({
      event: 'SessionStart',
      payload: {
        session_id: 'elsewhere-1',
        cwd: join(
          process.env.TMPDIR!,
          'elsewhere',
        ),
        source: 'startup',
      },
    })
    expect(elsewhere).toMatchObject({
      status: 0,
      stdout: '',
    })
  },
)

test(
  'the session-start hook of an installation runs the summary of its active build',
  async () => {
    const install = mkdtempSync(join(
      process.env.TMPDIR!,
      'install-',
    ))
    const active = 'dist.build.0c0c0c0c-0000-4000-8000-000000000003'

    for (const [
      build,
      name,
    ] of [
        [
          'dist',
          'launcher',
        ],
        [
          active,
          'active',
        ],
      ]) {
      mkdirSync(
        join(
          install,
          build!,
          'setup',
        ),
        { recursive: true },
      )
      writeFileSync(
        join(
          install,
          build!,
          'setup',
          'hook-context.js',
        ),
        `console.log('${name} summary for ' + process.argv[2])`,
      )
    }

    const pointer = join(
      install,
      'dist',
      'active-build.json',
    )
    writeFileSync(
      pointer,
      JSON.stringify({
        commit: 'c'.repeat(40),
        directory: active,
      }),
    )
    const start = () => hook({
      command: `'${HOOK}' claude SessionStart '${install}'`,
      event: 'SessionStart',
      payload: {
        session_id: 'installation-1',
        cwd: install,
        source: 'startup',
      },
    })

    expect(await start()).toMatchObject({
      status: 0,
      stdout: 'active summary for default\n',
    })
    rmSync(pointer)
    expect(await start()).toMatchObject({
      status: 0,
      stdout: 'launcher summary for default\n',
    })
  },
)

const shellHook = ({
  home = process.env.OTHRYS_HOME!,
  harness = 'claude',
  event = 'Stop',
}: {
  home?: string
  harness?: string
  event?: string
} = {}) => ({
  hooks: [
    {
      type: 'command',
      command: `'${home}/hooks/othrys-hook.sh' ${harness} ${event}`,
      timeout: 3,
    },
  ],
})

test(
  'server startup moves the shell hooks of every registered login folder to the program and leaves another home alone',
  async () => {
    const titan = await othrys.titan()
    const home = process.env.OTHRYS_HOME!
    const program = join(
      home,
      'hooks',
      'othrys-hook',
    )
    const second = {
      claude: mkdtempSync(join(
        process.env.TMPDIR!,
        'second-claude-',
      )),
      codex: mkdtempSync(join(
        process.env.TMPDIR!,
        'second-codex-',
      )),
    }
    const settings = join(
      home,
      'settings.json',
    )
    const savedSettings = readFileSync(
      settings,
      'utf8',
    )
    const configs = {
      claude: join(
        process.env.CLAUDE_CONFIG_DIR!,
        'settings.json',
      ),
      secondClaude: join(
        second.claude,
        'settings.json',
      ),
      secondCodex: join(
        second.codex,
        'hooks.json',
      ),
      otherHome: join(
        process.env.CODEX_HOME!,
        'hooks.json',
      ),
    }
    const otherHome = JSON.stringify({
      hooks: {
        Stop: [
          shellHook({
            home: '/other-home',
            harness: 'codex',
          }),
        ],
      },
    })

    const commands = ({ config }: { config: string }) => {
      const { hooks } = JSON.parse(readFileSync(
        config,
        'utf8',
      )) as { hooks: Record<string, { hooks: { command: string }[] }[]> }

      return Object.values(hooks).flatMap(groups => groups.flatMap(group =>
        group.hooks.map(handler => handler.command)))
    }

    onTestFinished(async () => {
      await othrys.restart({
        whileStopped: () => {
          writeFileSync(
            settings,
            savedSettings,
          )

          for (const config of Object.values(configs)) {
            rmSync(
              config,
              { force: true },
            )
          }
        },
      })
    })

    await othrys.restart({
      whileStopped: () => {
        const document = JSON.parse(readFileSync(
          settings,
          'utf8',
        ))
        document.accounts = {
          ...document.accounts,
          'claude:second': {
            provider: 'claude',
            folder: second.claude,
          },
          'codex:second': {
            provider: 'codex',
            folder: second.codex,
          },
        }
        writeFileSync(
          settings,
          JSON.stringify(document),
        )
        mkdirSync(
          process.env.CODEX_HOME!,
          { recursive: true },
        )
        writeFileSync(
          configs.otherHome,
          otherHome,
        )

        for (const [
          config,
          harness,
        ] of [
            [
              configs.claude,
              'claude',
            ],
            [
              configs.secondClaude,
              'claude',
            ],
            [
              configs.secondCodex,
              'codex',
            ],
          ] as const) {
          writeFileSync(
            config,
            JSON.stringify({ hooks: { Stop: [shellHook({ harness })] } }),
          )
        }
      },
    })

    for (const [
      config,
      harness,
    ] of [
        [
          configs.claude,
          'claude',
        ],
        [
          configs.secondClaude,
          'claude',
        ],
        [
          configs.secondCodex,
          'codex',
        ],
      ] as const) {
      const installed = commands({ config })
      expect(installed.some(command => command.startsWith(`'${program}' ${harness} Stop`))).toBe(true)
      expect(installed.filter(command => !command.startsWith(`'${program}' `))).toEqual([])
    }

    expect(readFileSync(
      configs.otherHome,
      'utf8',
    )).toBe(otherHome)
    const stop = commands({ config: configs.claude }).find(command => command.includes(' claude Stop '))
    expect(await hook({
      command: stop,
      event: 'Stop',
      payload: {
        session_id: 'installed-program',
        cwd: second.claude,
      },
    })).toMatchObject({
      status: 0,
      stdout: '',
    })
    await until({
      what: 'the installed program to report',
      check: () => sessionFacts({ session: 'installed-program' }),
    })
    writeFileSync(
      program,
      'if ( then',
    )
    expect(await hook({
      command: stop,
      event: 'Stop',
      damaged: true,
      payload: {
        session_id: 'damaged-program',
        cwd: second.claude,
      },
    })).toMatchObject({
      status: 0,
      stdout: '',
    })
    await othrys.restart()
    const check = parsed(await operation({
      env: process.env,
      args: [
        'setup',
        'check',
        '--titan',
        titan.id,
      ],
    })) as { missing?: { missing: string }[] }
    const hooksMissing = check.missing?.filter(item => [
      configs.claude,
      second.claude,
    ].some(path => item.missing.includes(path)))
    expect(hooksMissing).toEqual([])
  },
)

test(
  'a program that cannot be installed leaves the hooks of the last version in place',
  async () => {
    const config = join(
      process.env.CLAUDE_CONFIG_DIR!,
      'settings.json',
    )
    const folder = join(
      process.env.OTHRYS_HOME!,
      'hooks',
    )
    const before = JSON.stringify({ hooks: { Stop: [shellHook()] } })
    onTestFinished(() => {
      rmSync(
        folder,
        { force: true },
      )
      rmSync(config)
    })
    await othrys.restart({
      whileStopped: () => {
        writeFileSync(
          config,
          before,
        )
        removeScratch({ path: folder })
        writeFileSync(
          folder,
          'Not a folder',
        )
      },
    })
    expect(readFileSync(
      config,
      'utf8',
    )).toBe(before)
  },
)

test(
  'a new program that does not run on this computer never replaces the working one',
  async () => {
    const config = join(
      process.env.CLAUDE_CONFIG_DIR!,
      'settings.json',
    )
    const folder = join(
      process.env.OTHRYS_HOME!,
      'hooks',
    )
    const program = join(
      folder,
      'othrys-hook',
    )
    const copy = fs.copyFileSync
    const broken = vi.spyOn(
      fs,
      'copyFileSync',
    )
    broken.mockImplementation(() => {
      const copied = broken.mock.lastCall!

      if (String(copied[1]).startsWith(program)) {
        writeFileSync(
          copied[1],
          '#!/bin/sh\nexit 1\n',
        )
      } else {
        copy(...copied)
      }
    })
    syncBuiltinESMExports()
    onTestFinished(() => {
      broken.mockRestore()
      syncBuiltinESMExports()
      removeScratch({ path: folder })
      rmSync(config)
    })
    await othrys.restart({
      whileStopped: () => {
        writeFileSync(
          config,
          JSON.stringify({ hooks: { Stop: [shellHook()] } }),
        )
        removeScratch({ path: folder })
        mkdirSync(folder)
        writeFileSync(
          program,
          'The program of the last version',
        )
      },
    })
    expect(broken).toHaveBeenCalled()
    expect(readdirSync(folder)).toEqual(['othrys-hook'])
    expect(readFileSync(
      program,
      'utf8',
    )).toBe('The program of the last version')
  },
)

test(
  'setup check names gh as missing until it runs and is signed in',
  async () => {
    const titan = await othrys.titan()
    const folder = titan.folder({ name: 'gh-check' })
    const file = join(
      folder,
      'gh',
    )
    writeFileSync(
      file,
      '',
    )
    onTestFinished(() => {
      vi.unstubAllEnvs()
    })

    const missing = async ({ gh }: { gh: string }) => {
      vi.stubEnv(
        'OTHRYS_GH',
        gh,
      )
      const checked = await operation({
        env: process.env,
        args: [
          'setup',
          'check',
          '--titan',
          titan.id,
        ],
      })

      return (parsed(checked).missing ?? []).map((item: { name: string }) => item.name)
    }

    for (const gh of [
      join(
        folder,
        'absent',
      ),
      folder,
      file,
    ]) {
      expect((await missing({ gh })).filter((name: string) => name === 'gh')).toEqual(['gh'])
    }

    writeFileSync(
      file,
      '#!/bin/sh\n[ "$*" = "auth status" ] && [ -e "$0.signed-in" ]\n',
    )
    chmodSync(
      file,
      0o755,
    )
    expect(await missing({ gh: file })).toContain('gh')
    writeFileSync(
      `${file}.signed-in`,
      '',
    )
    expect(await missing({ gh: file })).not.toContain('gh')
  },
)

const quotaRow = async ({ titanId }: { titanId: string }) => {
  const { missing = [] } = parsed(await operation({
    env: process.env,
    args: [
      'setup',
      'check',
      '--titan',
      titanId,
    ],
  }))

  return missing.find((item: { name: string }) => item.name === 'quota-axi')
}

test(
  'setup check names a newer quota-axi until it is updated, and an update that fails says why',
  async () => {
    const titan = await othrys.titan()

    const update = [
      'setup',
      'quota-axi',
    ]
    expect(await quotaRow({ titanId: titan.id })).toBeUndefined()

    oldQuotaTool({ stuck: true })
    expect((await quotaRow({ titanId: titan.id })).missing).toBe('quota-axi 0.1.75 is out and 0.1.74 is installed')
    const refused = await titan.ownerRefused({ args: update })
    expect(refused.error).toContain('Failed to upgrade quota-axi')

    oldQuotaTool()
    await titan.owner({ args: update })
    expect(await quotaRow({ titanId: titan.id })).toBeUndefined()
  },
)

test(
  'setup check names a missing quota-axi until it is installed, and an install that fails says why',
  async () => {
    const titan = await othrys.titan()
    const install = [
      'setup',
      'quota-axi',
    ]

    missingQuotaTool({ stuck: true })
    expect((await quotaRow({ titanId: titan.id })).missing).toContain('quota-axi is not installed')
    const refused = await titan.ownerRefused({ args: install })
    expect(refused.error).toContain('npm could not install quota-axi (EACCES)')

    missingQuotaTool()
    await titan.owner({ args: install })
    expect(await quotaRow({ titanId: titan.id })).toBeUndefined()
  },
)

test(
  'setup check answers for the running Othrys, and for the terminal itself while Othrys is down',
  async () => {
    const titan = await othrys.titan()
    const folder = titan.folder({ name: 'gh-for-the-server' })
    const file = join(
      folder,
      'gh',
    )
    writeFileSync(
      file,
      '#!/bin/sh\nexit 0\n',
      { mode: 0o755 },
    )
    vi.stubEnv(
      'OTHRYS_GH',
      file,
    )
    onTestFinished(() => {
      vi.unstubAllEnvs()
    })

    const missingFromTerminalWithoutGh = async () => {
      const checked = await runOthrys({
        env: {
          ...process.env,
          OTHRYS_GH: join(
            folder,
            'absent',
          ),
        },
        args: [
          'setup',
          'check',
          '--titan',
          titan.id,
          '--json',
        ],
      })
      expect(checked).toMatchObject({
        status: 1,
        stderr: '',
      })

      return parsed(checked).missing.map((item: { name: string }) => item.name)
    }

    expect(await missingFromTerminalWithoutGh()).not.toContain('gh')
    await othrys.restart({
      whileStopped: async () => {
        expect(await missingFromTerminalWithoutGh()).toContain('gh')
      },
    })
  },
)

test(
  'a hook that runs while the server is down exits 0 at once, and its whole report lands when the server is back, however large and beside a damaged one',
  async () => {
    const spool = join(
      process.env.OTHRYS_HOME!,
      'titans',
      'default',
      'spool',
    )
    const prompts = {
      'offline-1': 'Written while Othrys was down',
      'offline-large': `Keep this complete ${'x'.repeat(LARGE_PROMPT_BYTES)}`,
    }
    await othrys.restart({
      whileStopped: async () => {
        writeFileSync(
          join(
            spool,
            '0-damaged.json',
          ),
          '{"v":1,"id":',
        )

        for (const [
          session,
          prompt,
        ] of Object.entries(prompts)) {
          expect(await hook({
            event: 'UserPromptSubmit',
            payload: {
              session_id: session,
              cwd: join(
                process.env.TMPDIR!,
                'offline',
              ),
              prompt,
            },
            env: {
              ...process.env,
              FORCE_COLOR: '1',
            },
          })).toMatchObject({
            status: 0,
            stdout: '',
            ended: true,
          })
        }

        const envelopes = readdirSync(spool)
          .filter(name => name.endsWith('.json') && name !== '0-damaged.json')
          .map(name => JSON.parse(readFileSync(
            join(
              spool,
              name,
            ),
            'utf8',
          )))

        for (const [
          session,
          prompt,
        ] of Object.entries(prompts)) {
          const envelope = envelopes.find(entry => entry.payload?.session_id === session)
          expect(envelope.payload.prompt).toBe(prompt)
          expect(envelope.at).toMatch(/\.\d{3}Z$/)
        }
      },
    })
    expect((await until({
      what: 'the spooled report to land',
      check: () => sessionFacts({ session: 'offline-1' }),
    })).title).toBe(prompts['offline-1'])
    expect((await until({
      what: 'the large report to land',
      check: () => sessionFacts({ session: 'offline-large' }),
    })).title).toMatch(/^Keep this complete x+…$/)
  },
)

test(
  'hook events that arrive together all reach the page without another hook to wake the server',
  async () => {
    const cwd = join(
      process.env.TMPDIR!,
      'burst',
    )
    const sessions = [
      'burst-1',
      'burst-2',
      'burst-3',
    ]
    await Promise.all(sessions.map(session => hook({
      event: 'UserPromptSubmit',
      payload: {
        session_id: session,
        cwd,
        prompt: `Prompt of ${session}`,
      },
    })))

    for (const session of sessions) {
      expect((await until({
        what: `the ${session} report to land`,
        check: () => sessionFacts({ session }),
      })).title).toBe(`Prompt of ${session}`)
    }
  },
)

test(
  'a hook event that arrives while the spool is being read still lands without another hook',
  async () => {
    const cwd = join(
      process.env.TMPDIR!,
      'during-drain',
    )
    const real = ingest.ingestSpool
    const held = Promise.withResolvers<void>()
    let batchRead = false
    const spy = vi.spyOn(
      ingest,
      'ingestSpool',
    ).mockImplementationOnce(async ({ titanId }) => {
      const read = await real({ titanId })
      batchRead = true
      await held.promise

      return read
    })
    onTestFinished(async () => {
      held.resolve()
      spy.mockRestore()
      await othrys.restart({})
    })
    rmSync(
      socketPath({ titanId: 'default' }),
      { force: true },
    )
    await hook({
      event: 'UserPromptSubmit',
      payload: {
        session_id: 'drain-1',
        cwd,
        prompt: 'First',
      },
    })
    await until({
      what: 'the first spool batch to be read',
      check: () => batchRead,
    })
    await hook({
      event: 'UserPromptSubmit',
      payload: {
        session_id: 'drain-2',
        cwd,
        prompt: 'Second',
      },
    })
    held.resolve()

    for (const session of [
      'drain-1',
      'drain-2',
    ]) {
      await until({
        what: `the ${session} report to land`,
        check: () => sessionFacts({ session }),
      })
    }
  },
)

test(
  'with the server down a hook keeps its event in the spool of its Titan and drops an unknown Titan without making a folder',
  async () => {
    const home = join(
      process.env.TMPDIR!,
      'folders-home',
    )

    const spool = ({ dir }: { dir: string }) => {
      const path = join(
        home,
        dir,
        'spool',
      )

      return existsSync(path) ? readdirSync(path) : []
    }

    mkdirSync(
      join(
        home,
        'titans',
        'h1',
      ),
      { recursive: true },
    )

    for (const titan of [
      'h1',
      'never-created',
    ]) {
      expect(await hook({
        event: 'UserPromptSubmit',
        payload: {
          session_id: `folders-${titan}`,
          cwd: join(
            process.env.TMPDIR!,
            'folders',
          ),
          prompt: `Reported to ${titan}`,
        },
        env: {
          ...process.env,
          OTHRYS_HOME: home,
          OTHRYS_TITAN: titan,
        },
      })).toMatchObject({
        status: 0,
        stdout: '',
      })
    }

    expect(spool({ dir: 'titans/h1' })).toHaveLength(1)
    expect(existsSync(join(
      home,
      'titans',
      'never-created',
    ))).toBe(false)
  },
)

function writeLegacyHookReport({
  titan,
  task,
  at,
  event,
  payload,
}: {
  titan: string
  task: string
  at: string
  event: string
  payload: Record<string, unknown>
}) {
  const id = `older-${randomUUID()}`
  const spool = join(
    process.env.OTHRYS_HOME!,
    'titans',
    titan,
    'spool',
  )
  const hidden = join(
    spool,
    `.tmp-${id}.json`,
  )
  mkdirSync(
    spool,
    { recursive: true },
  )
  writeFileSync(
    hidden,
    JSON.stringify({
      v: 1,
      id,
      at,
      harness: 'claude',
      event,
      task,
      payload,
    }),
  )
  renameSync(
    hidden,
    join(
      spool,
      `${id}.json`,
    ),
  )
}

test(
  'a child agent that an older hook reports makes no task, and its work is recorded on the task of its session',
  async () => {
    const titan = await othrys.titan()
    const cwd = titan.folder({ name: 'outside-agent' })
    await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--key',
        'attached',
        '--title',
        'Assigned outside work',
      ],
    })
    const assigned = await titan.task({ key: 'attached' })
    const env = {
      ...process.env,
      OTHRYS_TITAN: titan.id,
      OTHRYS_TASK: assigned.id,
    }
    const base = {
      session_id: 'root-agent',
      cwd,
    }
    await hook({
      event: 'UserPromptSubmit',
      payload: {
        ...base,
        prompt: 'Inspect the package',
      },
      env,
    })
    const root = await until({
      what: 'outside root session',
      check: () => sessionFacts({
        session: 'root-agent',
        titan: titan.id,
      }),
    })
    const later = ({ milliseconds }: { milliseconds: number }) =>
      new Date(Date.parse(root.lastSeen) + milliseconds).toISOString()
    const child = {
      ...base,
      agent_id: 'child-agent',
      agent_type: 'Explore',
    }
    writeLegacyHookReport({
      titan: titan.id,
      task: assigned.id,
      at: later({ milliseconds: 1 }),
      event: 'SubagentStart',
      payload: child,
    })
    await until({
      what: 'subagent session without a task card',
      check: async () => {
        const shown = await titan.owner({
          args: [
            'task',
            'sessions',
            '--full',
          ],
        })

        return shown.sessions.some((session: { agent: { agentId?: string } }) => session.agent.agentId === 'child-agent')
      },
    })
    expect((await titan.owner({
      args: [
        'task',
        'list',
      ],
    })).tasks).toHaveLength(1)
    await titan.owner({
      args: [
        'push',
        '--key',
        assigned.id,
        '--actor',
        'othrys',
        '--file',
        '-',
      ],
      input: JSON.stringify({
        agent: {
          provider: 'claude',
          sessionId: 'root-agent',
          agentId: 'child-agent',
        },
        settings: { model: 'test-model' },
      }),
    })
    writeLegacyHookReport({
      titan: titan.id,
      task: assigned.id,
      at: later({ milliseconds: 2 }),
      event: 'PreToolUse',
      payload: {
        ...child,
        tool_name: 'Bash',
        tool_input: { command: 'inspect-package' },
      },
    })
    await until({
      what: 'the child tool call to be observed',
      check: async () => {
        const shown = await titan.owner({
          args: [
            'task',
            'history',
            'attached',
            '--full',
          ],
        })

        return shown.events.some((event: { data?: { run?: { session?: string } } }) =>
          event.data?.run?.session === 'claude-code:root-agent/child-agent')
      },
    })
    const history = await titan.owner({
      args: [
        'task',
        'history',
        'attached',
        '--full',
      ],
    })
    expect(history.events).toContainEqual(expect.objectContaining({
      type: 'session.observed',
      data: expect.objectContaining({
        run: expect.objectContaining({
          session: 'claude-code:root-agent/child-agent',
          harness: 'claude-code',
        }),
      }),
    }))
  },
)

test(
  'outside recovery resets rotated snapshots and ignores rebound transcript batches',
  async () => {
    const titan = await othrys.titan()
    const folder = titan.folder({ name: 'recovery-races' })
    const rotated = join(
      folder,
      'rotated.jsonl',
    )
    const rebound = join(
      folder,
      'rebound.jsonl',
    )
    const replacement = join(
      folder,
      'replacement.jsonl',
    )
    const timestamp = Date.now()
    const startedAt = new Date(timestamp).toISOString()
    const finishedAt = new Date(timestamp + 1).toISOString()
    const start = `${JSON.stringify({
      type: 'user',
      timestamp: startedAt,
      message: {
        role: 'user',
        content: 'Offline work',
      },
    })}\n`
    const finish = `${JSON.stringify({
      type: 'assistant',
      timestamp: finishedAt,
      message: {
        stop_reason: 'end_turn',
        content: [],
      },
    })}\n`
    const padding = `${JSON.stringify({
      type: 'padding',
      text: 'x'.repeat(1024),
    })}\n`

    for (const [
      sessionId,
      path,
    ] of [
        [
          'rotated-recovery',
          rotated,
        ],
        [
          'rebound-recovery',
          rebound,
        ],
      ]) {
      await titan.owner({
        args: [
          'push',
          '--key',
          sessionId!,
          '--file',
          '-',
        ],
        input: JSON.stringify({
          agent: {
            provider: 'claude',
            sessionId,
            transcriptPath: path,
          },
          terminal: { tty: '/dev/ttys99999' },
        }),
      })
      await titan.owner({
        args: [
          'task',
          'create',
          '--no-start',
          '--key',
          sessionId!,
          '--title',
          sessionId!,
        ],
      })
      await titan.owner({
        args: [
          'task',
          'attach',
          sessionId!,
          '--session',
          `claude:${sessionId}`,
        ],
      })
    }

    const nativeRead = transcriptReader.readTranscript
    let reboundWrite: Promise<unknown> | undefined
    let rotatedOnce = false
    let reboundReads = 0
    const spy = vi.spyOn(
      transcriptReader,
      'readTranscript',
    ).mockImplementation(({
      cursor,
      ...options
    }) => {
      const tail = nativeRead({
        cursor,
        ...options,
      })

      if (cursor.source === rotated && tail && !rotatedOnce) {
        rotatedOnce = true
        const next = `${rotated}.next`
        writeFileSync(
          next,
          start + padding.repeat(3000) + finish,
        )
        renameSync(
          next,
          rotated,
        )
      }

      if (cursor.source === rebound && tail) {
        reboundReads++
      }

      if (cursor.source === rebound && tail && reboundReads === 1 && cursor.pos === 0) {
        reboundWrite = withWriter({
          titanId: titan.id,
          fn: ({ writer }) => {
            const session = writer.state.sessions!['claude:rebound-recovery']!
            applyDecision({
              writer,
              decision: decideSessionFacts({
                state: writer.state,
                session,
                fields: {
                  agent: {
                    ...session.agent,
                    transcriptPath: replacement,
                  },
                  activity: 'working',
                },
                meta: {
                  actor: 'othrys',
                  at: startedAt,
                },
              }),
            })
          },
        })
      }

      return tail
    })
    onTestFinished(() => spy.mockRestore())
    await othrys.restart({
      whileStopped: () => {
        writeFileSync(
          rotated,
          start + padding.repeat(2000),
        )
        writeFileSync(
          rebound,
          finish + padding.repeat(2000),
        )
        writeFileSync(
          replacement,
          start,
        )
      },
      restored: titan,
    })
    await reboundWrite
    const sessions = (await titan.owner({
      args: [
        'task',
        'sessions',
        '--full',
      ],
    })).sessions
    expect(rotatedOnce).toBe(true)
    expect(reboundReads).toBe(1)
    expect.soft(sessions).toContainEqual(expect.objectContaining({
      id: 'claude:rotated-recovery',
      activity: 'finished',
    }))
    const bound = sessions.find((session: { id: string }) => session.id === 'claude:rebound-recovery')
    expect(bound.agent.transcriptPath).toBe(replacement)
    expect.soft(bound.activity).toBe('working')
  },
)

test(
  'setup preserves a custom skill and reports how to install the shipped one',
  async () => {
    const home = mkdtempSync(join(
      tmpdir(),
      'othrys-skill-conflict-',
    ))
    onTestFinished(() => rmSync(
      home,
      {
        recursive: true,
        force: true,
      },
    ))
    const env = {
      ...process.env,
      HOME: home,
      OTHRYS_HOME: join(
        home,
        '.othrys',
      ),
    }
    const customSkill = join(
      home,
      '.agents',
      'skills',
      'othrys-use-cli',
    )
    mkdirSync(
      customSkill,
      { recursive: true },
    )
    writeFileSync(
      join(
        customSkill,
        'SKILL.md',
      ),
      'Keep my local skill',
    )
    const legacy = join(
      home,
      '.agents',
      'skills',
      'othrys-cli',
    )
    symlinkSync(
      join(
        import.meta.dirname,
        '..',
        '..',
        'skills',
        'othrys-cli',
      ),
      legacy,
    )
    const preview = await operation({
      args: [
        'setup',
        'skills',
        '--preview',
      ],
      env,
    })
    expect(preview.status).toBe(0)
    expect(lstatSync(legacy).isSymbolicLink()).toBe(true)
    expect(parsed(preview).skills).toContainEqual(expect.objectContaining({
      path: legacy,
      change: 'removed',
    }))

    const installed = await operation({
      args: [
        'setup',
        'skills',
      ],
      env,
    })
    expect(
      installed.status,
      installed.stdout,
    ).toBe(0)
    expect(lstatSync(
      legacy,
      { throwIfNoEntry: false },
    )).toBeUndefined()
    expect(parsed(installed).notices).toContainEqual(expect.objectContaining({
      reason: expect.stringContaining(customSkill),
      clear: expect.stringContaining('othrys setup skills'),
    }))
    expect(readFileSync(
      join(
        customSkill,
        'SKILL.md',
      ),
      'utf8',
    )).toBe('Keep my local skill')
    expect(existsSync(join(
      home,
      '.agents',
      'skills',
      'othrys-report-progress',
      'SKILL.md',
    ))).toBe(true)
  },
)

test(
  'server startup replaces owned legacy global skill links and preserves custom skills',
  async () => {
    const source = join(
      import.meta.dirname,
      '..',
      '..',
      'skills',
    )
    const agents = join(
      process.env.HOME!,
      '.agents',
      'skills',
    )
    const claude = join(
      process.env.CLAUDE_CONFIG_DIR!,
      'skills',
    )
    mkdirSync(
      agents,
      { recursive: true },
    )
    mkdirSync(
      claude,
      { recursive: true },
    )
    const oldLink = join(
      agents,
      'othrys-cli',
    )
    symlinkSync(
      join(
        source,
        'othrys-cli',
      ),
      oldLink,
    )
    const custom = join(
      claude,
      'othrys-cli',
    )
    mkdirSync(
      custom,
      { recursive: true },
    )
    writeFileSync(
      join(
        custom,
        'SKILL.md',
      ),
      'Keep my custom skill',
    )

    await othrys.restart()

    expect(lstatSync(
      oldLink,
      { throwIfNoEntry: false },
    )).toBeUndefined()
    expect(readFileSync(
      join(
        agents,
        'othrys-use-cli',
        'SKILL.md',
      ),
      'utf8',
    )).toBe(
      readFileSync(
        join(
          source,
          'othrys-use-cli',
          'SKILL.md',
        ),
        'utf8',
      ),
    )
    expect(readFileSync(
      join(
        custom,
        'SKILL.md',
      ),
      'utf8',
    )).toBe('Keep my custom skill')
    await othrys.restart()
    expect(existsSync(join(
      agents,
      'othrys-use-cli',
      'SKILL.md',
    ))).toBe(true)
  },
)

test(
  'server startup gives a newly shipped skill to a folder that has the Othrys skills, and to no other',
  async () => {
    const source = join(
      import.meta.dirname,
      '..',
      '..',
      'skills',
    )
    const agents = join(
      process.env.HOME!,
      '.agents',
      'skills',
    )
    const claude = join(
      process.env.CLAUDE_CONFIG_DIR!,
      'skills',
    )
    const linkIn = ({
      folder,
      name,
    }: {
      folder: string
      name: string
    }) => join(
      folder,
      name,
    )

    for (const folder of [
      agents,
      claude,
    ]) {
      mkdirSync(
        folder,
        { recursive: true },
      )

      for (const name of [
        'othrys-use-cli',
        'othrys-schedule',
      ]) {
        rmSync(
          linkIn({
            folder,
            name,
          }),
          {
            recursive: true,
            force: true,
          },
        )
      }
    }

    symlinkSync(
      join(
        source,
        'othrys-use-cli',
      ),
      linkIn({
        folder: agents,
        name: 'othrys-use-cli',
      }),
    )
    await othrys.restart()
    expect(readFileSync(
      join(
        agents,
        'othrys-schedule',
        'SKILL.md',
      ),
      'utf8',
    )).toContain('name: othrys-schedule')
    expect(existsSync(linkIn({
      folder: claude,
      name: 'othrys-schedule',
    }))).toBe(false)
  },
)

test(
  'server startup keeps serving when the global skills path cannot hold links',
  async () => {
    const skills = join(
      process.env.HOME!,
      '.agents',
      'skills',
    )
    const saved = skills + '.saved'
    mkdirSync(
      skills,
      { recursive: true },
    )
    renameSync(
      skills,
      saved,
    )
    writeFileSync(
      skills,
      'Not a directory',
    )

    try {
      await othrys.restart()
      const response = await fetch(`http://127.0.0.1:${othrys.port()}/health`)
      expect(response.ok).toBe(true)
    } finally {
      rmSync(
        skills,
        { force: true },
      )
      renameSync(
        saved,
        skills,
      )
      await othrys.restart()
    }
  },
)

test(
  'spool cleanup removes old temporary files and leaves fresh files and directories',
  async () => {
    const spool = join(
      process.env.OTHRYS_HOME!,
      'titans',
      'default',
      'spool',
    )
    const abandoned = join(
      spool,
      '.tmp-abandoned.json',
    )
    const writing = join(
      spool,
      '.tmp-writing.json',
    )
    const directory = join(
      spool,
      '.tmp-directory',
    )
    await othrys.restart({
      whileStopped: () => {
        mkdirSync(
          spool,
          { recursive: true },
        )
        writeFileSync(
          abandoned,
          '{"v":1',
        )
        writeFileSync(
          writing,
          '{"v":1',
        )
        const longAgo = new Date(Date.now() - 3_600_000)
        mkdirSync(directory)
        utimesSync(
          directory,
          longAgo,
          longAgo,
        )
        utimesSync(
          abandoned,
          longAgo,
          longAgo,
        )
      },
    })
    await until({
      what: 'the abandoned file to be removed',
      check: () => !existsSync(abandoned),
    })
    expect(existsSync(writing)).toBe(true)
    expect(lstatSync(directory).isDirectory()).toBe(true)
    rmSync(writing)
    rmSync(
      directory,
      { recursive: true },
    )
  },
)

test(
  'a session Othrys runs reports only the pull request it opens, which links to its task',
  async () => {
    const titan = await othrys.titan()
    const folder = titan.folder({ name: 'hosted-hooks' })
    await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--key',
        'hosted-hooks',
        '--title',
        'Open the pull request',
        '--folder',
        folder,
      ],
    })
    await titan.owner({
      args: [
        'task',
        'start',
        'hosted-hooks',
      ],
    })
    const worker = await titan.agent({ cwd: folder })
    const home = mkdtempSync(join(
      process.env.TMPDIR!,
      'hosted-home-',
    ))
    mkdirSync(
      join(
        home,
        'titans',
        titan.id,
      ),
      { recursive: true },
    )
    const payload = {
      session_id: worker.id,
      cwd: folder,
    }
    const pullRequest = {
      ...payload,
      tool_name: 'Bash',
      tool_input: { command: 'git push && gh pr create --fill' },
      tool_response: {
        bashEditDiff: 'https://github.com/example/checkout/pull/40',
        stdout: 'https://github.com/example/checkout/pull/41\n',
      },
    }

    for (const [
      event,
      report,
    ] of [
        [
          'SessionStart',
          payload,
        ],
        [
          'UserPromptSubmit',
          payload,
        ],
        [
          'Stop',
          payload,
        ],
        [
          'PostToolUse',
          {
            ...payload,
            tool_name: 'Bash',
            tool_input: { command: 'pnpm test' },
          },
        ],
        [
          'PostToolUse',
          pullRequest,
        ],
      ] as const) {
      expect(await hook({
        event,
        payload: report,
        env: {
          ...worker.env,
          OTHRYS_HOME: home,
        },
      })).toMatchObject({
        status: 0,
        stdout: '',
        ended: true,
      })
    }

    const spool = join(
      home,
      'titans',
      titan.id,
      'spool',
    )
    expect(readdirSync(spool).map(name => JSON.parse(readFileSync(
      join(
        spool,
        name,
      ),
      'utf8',
    )).payload)).toEqual([expect.objectContaining(pullRequest)])

    await hook({
      event: 'PostToolUse',
      payload: {
        ...pullRequest,
        tool_response: { bashEditDiff: 'https://github.com/example/checkout/pull/40' },
      },
      env: worker.env,
    })
    await hook({
      event: 'PostToolUse',
      payload: {
        ...pullRequest,
        tool_input: { command: 'git push && gh pr\tcreate --fill' },
      },
      env: worker.env,
    })
    const links = await until({
      what: 'the pull request to be linked to the task',
      check: async () => {
        const { task } = await titan.owner({
          args: [
            'task',
            'show',
            'hosted-hooks',
            '--full',
          ],
        })

        return task.links.length > 0 && task.links
      },
    })
    expect(links.map((link: { url: string }) => link.url)).toEqual(['https://github.com/example/checkout/pull/41'])
  },
)

test(
  'an outside session stays working while a background agent runs after its turn, and finishes with it',
  async () => {
    const payload = {
      session_id: 'background-agent',
      cwd: join(
        process.env.TMPDIR!,
        'background-agent',
      ),
    }
    const stop = ({ tasks }: { tasks: { type: string }[] }) => hook({
      event: 'Stop',
      payload: {
        ...payload,
        background_tasks: tasks,
      },
    })
    const activity = async () => (await sessionFacts({ session: payload.session_id }))?.activity
    await stop({
      tasks: [
        { type: 'shell' },
        { type: 'subagent' },
      ],
    })
    await until({
      what: 'the session to be seen working',
      check: async () => await activity() === 'working',
    })
    await stop({ tasks: [{ type: 'shell' }] })
    await until({
      what: 'the session to finish',
      check: async () => await activity() === 'finished',
    })
  },
)

test(
  'setup replaces an older install that hooked every tool call with only the events Othrys uses, and keeps other hooks',
  async () => {
    const login = mkdtempSync(join(
      process.env.TMPDIR!,
      'older-hooks-',
    ))
    const config = join(
      login,
      'settings.json',
    )
    const env = {
      ...process.env,
      CLAUDE_CONFIG_DIR: login,
    }
    const install = () => operation({
      args: [
        'setup',
        'hooks',
        '--harness',
        'claude',
        '--allow-custom-home',
      ],
      env,
    })
    const own = {
      matcher: 'Bash',
      hooks: [
        {
          type: 'command',
          command: 'my-guard',
        },
      ],
    }
    writeFileSync(
      config,
      JSON.stringify({
        hooks: {
          PreToolUse: [
            own,
            shellHook({ event: 'PreToolUse' }),
          ],
          PostToolUse: [shellHook({ event: 'PostToolUse' })],
          SubagentStart: [shellHook({ event: 'SubagentStart' })],
          Stop: [shellHook({ event: 'Stop' })],
        },
      }),
    )
    expect((await install()).status).toBe(0)
    const { hooks } = JSON.parse(readFileSync(
      config,
      'utf8',
    )) as {
      hooks: Record<string, {
        matcher?: string
        hooks: { if?: string }[]
      }[]>
    }

    expect(hooks.PreToolUse).toEqual([own])
    expect(hooks).not.toHaveProperty('SubagentStart')
    expect(hooks.Stop).toHaveLength(1)
    expect(hooks.PostToolUse).toHaveLength(1)
    expect(hooks.PostToolUse![0]!.matcher).toBe('Bash')
    expect(hooks.PostToolUse![0]!.hooks.map(handler => handler.if)).toEqual([
      'Bash(gh pr create *)',
      'Bash(gh-axi pr create *)',
    ])
    expect(parsed(await install()).hooks).toContainEqual(expect.objectContaining({ change: 'unchanged' }))
  },
)

test(
  'setup check says how to add the hook program when the build has none',
  async () => {
    const titan = await othrys.titan()
    const program = join(
      process.env.OTHRYS_HOME!,
      'hooks',
      'othrys-hook',
    )
    const away = `${program}.away`
    const { builtFile } = installation
    const built = vi.spyOn(
      installation,
      'builtFile',
    ).mockImplementation(({ path }) => path[0] === 'hook-program' ? undefined : builtFile({ path }))
    const installed = existsSync(program)

    if (installed) {
      renameSync(
        program,
        away,
      )
    }

    onTestFinished(() => {
      built.mockRestore()

      if (installed) {
        renameSync(
          away,
          program,
        )
      }
    })

    const { missing } = parsed(await operation({
      env: process.env,
      args: [
        'setup',
        'check',
        '--titan',
        titan.id,
      ],
    })) as {
      missing: {
        name: string
        fix: string
      }[]
    }
    expect(missing.find(({ name }) => name === 'hooks')?.fix).toContain('https://rustup.rs')
  },
)
