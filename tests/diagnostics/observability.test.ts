// Runs for: apps/server/diagnostics, apps/server/schedules/notices.ts
import { recoveryCandidates } from '#diagnostics/recovery-state.ts'
import type { NativeHealth } from '#diagnostics/health.ts'
import { emptyTitan } from '#store/empty-titan.ts'
import type { TitanState } from '#store/model.ts'
import { logPageLines } from '#diagnostics/page-lines.ts'
import { titanDir } from '#store/home-migration.ts'
import { spoolDir } from '#store/storage.ts'
import { ingestSpool } from '#hooks/ingest.ts'
import { readEvents } from '#store/event-log.ts'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { watchAgent } from '#agents/agent-memory.ts'
import { AsyncResource } from 'node:async_hooks'
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { beforeAll, expect, onTestFinished, test, vi } from 'vitest'
import { flushLogs, log, logMode } from '#diagnostics/diagnostics.ts'
import { logFiles } from '#diagnostics/log-files.ts'
import { withLogRequest } from '#diagnostics/context.ts'
import { flushRepeatedLines } from '#diagnostics/repeated-lines.ts'
import { logFailure } from '#diagnostics/log-failure.ts'
import { runProcess } from '#app/run-process.ts'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { applyDecision } from '#store/decision.ts'
import { operationEvent } from '#titan/operations.ts'
import { titanSend } from '#messages/send-cli.ts'
import { withWriter } from '#store/writer.ts'
import { performanceReport } from '#diagnostics/performance.ts'
import { startProcessLines } from '#diagnostics/process-line.ts'
import { saveSchedule, recordSchedule, deleteSchedule } from '#schedules/files.ts'
import { readSchedules } from '#schedules/read.ts'
import { queueScheduleNotices } from '#schedules/notices.ts'
import { othrys as othrysCommand, startOthrys, until, type Othrys } from '../setup/othrys.ts'

let othrys: Othrys
beforeAll(async () => {
  othrys = await startOthrys()
})

function lines() {
  return logFiles().flatMap(file => readFileSync(
    file.path,
    'utf8',
  ).trim()
    .split('\n')
    .filter(Boolean)
    .map(line => JSON.parse(line)))
}

test(
  'an unavailable schedule notice recipient is logged once while other schedules can continue',
  async () => {
    const titan = await othrys.titan()
    const id = randomUUID()
    const run = randomUUID()
    const now = Date.parse('2027-01-01T00:00:00.000Z')
    const schedule = saveSchedule({
      actor: 'cli',
      now,
      input: {
        id,
        title: 'Private schedule title',
        titanId: titan.id,
        enabled: false,
        when: {
          kind: 'interval',
          firstAt: new Date(now).toISOString(),
          hours: 1,
        },
        action: {
          kind: 'worker',
          instructions: 'Private worker instructions',
        },
      },
    })
    onTestFinished(() => deleteSchedule({
      id,
      actor: 'cli',
      now,
    }))
    recordSchedule({
      saved: readSchedules().find(saved => saved.id === id)!,
      actor: 'cli',
      now,
      change: {
        t: 'schedule.run',
        run: {
          id: run,
          scheduleId: id,
          dueAt: new Date(now).toISOString(),
          recordedAt: new Date(now).toISOString(),
          late: false,
          status: 'failed',
          detail: 'Synthetic dispatch failure',
          request: {
            ...schedule,
            titanId: 'removed-schedule-recipient',
          },
        },
      },
    })

    for (let attempt = 0; attempt < 2; attempt++) {
      await queueScheduleNotices({
        titanId: titan.id,
        closed: () => false,
      })
    }

    await flushLogs()
    const failures = lines().filter(line => line.operation === 'schedules.notice' && line.correlationId === run)
    expect(failures).toHaveLength(1)
    expect(failures[0]).toMatchObject({
      level: 'error',
      titanId: 'removed-schedule-recipient',
      ms: expect.any(Number),
    })
    expect(JSON.stringify(failures)).not.toContain('Private schedule title')
    expect(JSON.stringify(failures)).not.toContain('Private worker instructions')
  },
)

test(
  'commands, HTTP, history and resource samples leave bounded measurements without message text',
  async () => {
    const titan = await othrys.titan()
    await titan.owner({
      args: [
        'settings',
        'set',
        '--json',
        '{"logs":"on"}',
      ],
    })
    await until({
      what: 'the server applies On logging',
      check: () => logMode() === 'on',
    })
    await flushLogs()
    const onStart = lines().length
    expect((await othrysCommand({
      args: [
        'titan',
        '--titan',
        titan.id,
        '--json',
      ],
      env: process.env,
    })).status).toBe(0)
    const spool = spoolDir({ dir: titanDir({ titanId: titan.id }) })
    mkdirSync(
      spool,
      { recursive: true },
    )
    const report = {
      key: 'observation',
      card: { title: 'Observation probe' },
      actor: 'command',
    }
    writeFileSync(
      join(
        spool,
        'observation-1.json',
      ),
      JSON.stringify({
        ...report,
        id: 'observation-1',
        at: '2026-01-01T00:00:00.000Z',
      }),
    )
    writeFileSync(
      join(
        spool,
        'observation-2.json',
      ),
      JSON.stringify({
        ...report,
        id: 'observation-2',
        at: '2026-01-01T00:00:01.000Z',
      }),
    )
    expect((await ingestSpool({ titanId: titan.id })).ingested).toBe(2)
    await fetch(`http://127.0.0.1:${othrys.port()}/health`)
    await flushLogs()
    const onLines = lines().slice(onStart)
    expect(onLines.some(line => line.operation === 'http.request' && line.status === '200')).toBe(false)
    expect(onLines.some(line => line.operation === 'events.read' && line.ms < 100)).toBe(false)
    expect(onLines.some(line => line.operation === 'hook.push')).toBe(false)
    expect(onLines.some(line => line.operation === 'card.observed')).toBe(false)
    expect(onLines.some(line => line.operation === 'command.cli')).toBe(true)
    await titan.owner({
      args: [
        'settings',
        'set',
        '--json',
        '{"logs":"detailed"}',
      ],
    })
    await until({
      what: 'the server applies Detailed logging',
      check: () => logMode() === 'detailed',
    })
    expect((await othrysCommand({
      args: [
        'titan',
        '--titan',
        titan.id,
        '--json',
      ],
      env: process.env,
    })).status).toBe(0)
    await titan.owner({
      args: ['history'],
    })
    expect((await othrysCommand({
      args: [
        'send',
        '--titan',
        titan.id,
        '--task',
        'task-that-is-not-there',
        '--text',
        'private-owner-message',
      ],
      env: process.env,
    })).status).toBe(1)
    await fetch(`http://127.0.0.1:${othrys.port()}/health?token=private-request-value`)
    await flushLogs()
    const sampleStart = lines().length
    const cache = spawn(
      process.execPath,
      [
        '-e',
        'setInterval(() => {}, 1000)',
      ],
    )
    watchAgent({
      child: cache,
      ids: { titanId: titan.id },
    })
    const sample = startProcessLines({ every: 20 })

    try {
      await until({
        what: 'resource sample',
        check: async () => {
          await flushLogs()

          return lines().slice(sampleStart)
            .some(line => line.operation === 'agent.memory' && line.agents.some((agent: { rss: number }) => agent.rss > 0))
        },
      })
    } finally {
      sample.stop()
      cache.kill()
      await once(
        cache,
        'exit',
      )
    }

    logPageLines({
      value: [
        {
          operation: 'page.slow-interaction',
          surface: 'settings',
          action: 'settings.open',
          ms: 120,
          totalMs: 120,
          samples: 1,
          frameCount: 3,
          inputDelayMs: 8,
          processingMs: 100,
          presentationMs: 12,
          privateText: 'private-owner-message',
        },
        {
          operation: 'page.privacy',
          level: 'error',
          error: {
            name: 'Error',
            message: 'x'.repeat(200),
            stack: 'Error: ' + 'x'.repeat(200) + '\n    at private-page-secret\n    at app.js:1:2',
          },
        },
      ],
    })
    log({
      operation: 'privacy.probe',
      level: 'error',
      error: new Error(
        'private-owner-message token=secret\n    at private-message-frame',
        { cause: new Error('private-worker-message') },
      ),
    })
    await flushLogs()
    const recorded = lines()
    expect(recorded).toContainEqual(expect.objectContaining({
      source: 'web',
      operation: 'page.slow-interaction',
      surface: 'settings',
      action: 'settings.open',
      ms: 120,
      totalMs: 120,
      samples: 1,
      frameCount: 3,
      inputDelayMs: 8,
      processingMs: 100,
      presentationMs: 12,
    }))
    expect(recorded.find(line => line.operation === 'page.slow-interaction')).not.toHaveProperty('privateText')
    expect(recorded).toEqual(expect.arrayContaining([
      expect.objectContaining({
        operation: 'command.cli',
        level: 'info',
        startedAt: expect.any(String),
        ms: expect.any(Number),
      }),
      expect.objectContaining({
        operation: 'http.request',
        name: 'health',
        status: '200',
        ms: expect.any(Number),
      }),
      expect.objectContaining({
        operation: 'events.read',
        count: expect.any(Number),
        ms: expect.any(Number),
      }),
      expect.objectContaining({
        operation: 'process',
        rss: expect.any(Number),
        heapUsed: expect.any(Number),
        activeResources: expect.any(Number),
        cpuPercent: expect.any(Number),
      }),
      expect.objectContaining({
        operation: 'storage',
        stateBytes: expect.any(Number),
        logBytes: expect.any(Number),
      }),
      expect.objectContaining({
        operation: 'privacy.probe',
        error: expect.objectContaining({
          fingerprint: expect.any(String),
          cause: expect.any(Object),
        }),
      }),
    ]))
    const command = recorded.filter(line => line.operation === 'command.cli'
      && line.name === 'titan' && line.titanId === titan.id).at(-1)
    expect(command).not.toHaveProperty('code')
    expect(recorded).toContainEqual(expect.objectContaining({
      operation: 'command.cli',
      name: 'send',
      exitCode: 1,
      code: 'NOT_FOUND',
    }))
    expect(command.requestId).toEqual(expect.any(String))
    expect(recorded).toContainEqual(expect.objectContaining({
      operation: 'http.request',
      requestId: command.requestId,
    }))
    expect(JSON.stringify(recorded)).not.toMatch(/private-owner-message|private-worker-message|private-request-value|private-message-frame|private-page-secret/)
  },
)

test(
  'request ids expire for continuations and stay separate from message correlation',
  async () => {
    let later: (() => void) | undefined
    await withLogRequest({
      requestId: 'first-request',
      run: async () => {
        log({
          operation: 'request.active',
          correlationId: 'message-id',
        })
        const resource = new AsyncResource('later-turn')
        later = () => resource.runInAsyncScope(() => log({ operation: 'request.later' }))
      },
    })
    later!()
    await flushLogs()
    expect(lines()).toContainEqual(expect.objectContaining({
      operation: 'request.active',
      requestId: 'first-request',
      correlationId: 'message-id',
    }))
    expect(lines().find(line => line.operation === 'request.later').requestId).toBeUndefined()
  },
)

test(
  'On mode suppresses successful git lookups and counts repeated failures per interval',
  async () => {
    const titan = await othrys.titan()
    await titan.owner({
      args: [
        'settings',
        'set',
        '--json',
        '{"logs":"on"}',
      ],
    })
    await until({
      what: 'the server applies On logging',
      check: () => logMode() === 'on',
    })
    await flushLogs()
    const start = lines().length
    const gitFolder = titan.folder({ name: 'git-probe' })
    await runProcess({
      command: 'git',
      args: ['init'],
      cwd: gitFolder,
    })
    await runProcess({
      command: 'git',
      args: [
        'rev-parse',
        '--git-dir',
      ],
      cwd: titan.folder({ name: 'git-probe' }),
    })
    await runProcess({
      command: 'git',
      args: [
        'symbolic-ref',
        'HEAD',
      ],
      cwd: titan.folder({ name: 'git-probe' }),
    })
    await runProcess({
      command: 'git',
      args: ['remote'],
      cwd: titan.folder({ name: 'git-probe' }),
    })
    await runProcess({
      command: 'git',
      args: [
        'rev-parse',
        '--invalid-option',
      ],
      cwd: '/nonexistent-synthetic-folder',
    })
    vi.useFakeTimers()

    try {
      const error = new Error('synthetic repeated failure')
      log({
        operation: 'repeat.probe',
        level: 'error',
        error,
      })
      log({
        operation: 'repeat.probe',
        level: 'error',
        error,
      })
      log({
        operation: 'repeat.probe',
        level: 'error',
        error,
      })
      await vi.advanceTimersByTimeAsync(60_000)
      await flushLogs()
      const added = lines().slice(start)
      expect(added.filter(line => line.operation === 'exec' && line.name !== 'git init' && line.exitCode === 0)).toEqual([])
      expect(added.some(line => line.operation === 'exec' && line.exitCode !== 0)).toBe(true)
      expect(added.filter(line => line.operation === 'repeat.probe')).toHaveLength(2)
      expect(added.filter(line => line.operation === 'repeat.probe').map(line => line.repeatCount)).toEqual([
        undefined,
        2,
      ])
    } finally {
      vi.useRealTimers()
      flushRepeatedLines()
    }
  },
)

test(
  'performance includes agent and storage samples without operation rows',
  async () => {
    log({
      operation: 'process',
      heapUsed: 1048576,
      activeResources: 5,
    })
    log({
      operation: 'agent.memory',
      agents: [
        {
          titanId: 'synthetic',
          rss: 2097152,
        },
      ],
    })
    log({
      operation: 'storage',
      stateBytes: 4194304,
      logBytes: 5242880,
    })
    await flushLogs()
    const report = await performanceReport({
      since: Date.now() - 3600000,
      until: Date.now(),
      limit: 10,
    })
    expect(report.operations.some(row => [
      'storage',
      'agent.memory',
    ].includes(row.operation))).toBe(false)
    expect(report.memory).toContainEqual(expect.objectContaining({
      agentsMB: 2,
      stateMB: 4,
      logsMB: 5,
      activeResources: 5,
    }))
    const error = new Error('private\n    at private-stack-message')
    error.name = 'TimeoutError'
    const failure = logFailure({
      error: new AggregateError(
        [error],
        'private aggregate',
      ),
    })
    expect(failure.errors).toEqual([
      expect.objectContaining({
        name: 'TimeoutError',
        stack: expect.stringContaining('observability.test'),
      }),
    ])
    expect(JSON.stringify(failure)).not.toContain('private')
    const mismatched = new Error('safe header')
    mismatched.stack = 'Error: safe header but truncated\n    at private-custom-message'
    expect(logFailure({ error: mismatched }).stack).toBeUndefined()
  },
)

test(
  'resource sampling leaves the half-written log of a home that no server opened as it is',
  async () => {
    const titan = await othrys.titan()
    const home = titan.folder({ name: 'unopened-home' })
    const unserved = join(
      home,
      'titans',
      'unserved',
    )
    mkdirSync(
      unserved,
      { recursive: true },
    )
    const halfWritten = join(
      unserved,
      'titan.log',
    )
    writeFileSync(
      halfWritten,
      '{"n":1',
    )
    const result = await runProcess({
      command: process.execPath,
      args: [
        '--conditions=source',
        '--input-type=module',
        '-e',
        `
      import { readFileSync } from 'node:fs';
      import { openLogs, closeLogs, flushLogs } from '#diagnostics/diagnostics.ts';
      import { logFiles } from '#diagnostics/log-files.ts';
      import { startProcessLines } from '#diagnostics/process-line.ts';
      import { until } from './tests/setup/until.ts';

      openLogs();
      const sampler = startProcessLines({ every: 20 });

      await until({
        what: 'a storage sample',
        check: async () => {
          await flushLogs();
          return logFiles().some(file => readFileSync(file.path, 'utf8').includes('"storage"'));
        },
      });

      sampler.stop();
      closeLogs();
      `,
      ],
      env: {
        ...process.env,
        OTHRYS_HOME: home,
      },
    })
    expect(
      result.status,
      result.stderr,
    ).toBe(0)
    expect(readFileSync(
      halfWritten,
      'utf8',
    )).toBe('{"n":1')
  },
)

test(
  'a UTC rollover charges buffered earlier files before the next cleanup',
  async () => {
    const titan = await othrys.titan()
    const home = titan.folder({ name: 'rollover-logs' })
    const module = new URL(
      '../../apps/server/diagnostics/diagnostics.ts',
      import.meta.url,
    ).href
    const result = await runProcess({
      command: process.execPath,
      args: [
        '--conditions=source',
        '--input-type=module',
        '-e',
        `
      import { openLogs, closeLogs, writeLine, setLogBudget, flushLogs } from ${JSON.stringify(module)};
      openLogs();
      setLogBudget({ maxBytes: 4000 });
      for (let i = 0; i < 8; i++) {
        writeLine({ source: 'server', at: '2026-01-01T23:59:59.000Z',
          line: { operation: 'rollover', name: 'x'.repeat(200) } });
      }
      for (let i = 0; i < 20; i++) {
        writeLine({ source: 'server', at: '2026-01-02T00:00:00.000Z',
          line: { operation: 'rollover', name: 'x'.repeat(200) } });
      }
      await flushLogs();
      closeLogs();
    `,
      ],
      env: {
        ...process.env,
        OTHRYS_HOME: home,
      },
    })
    expect(result.status).toBe(0)
    const first = readFileSync(join(
      home,
      'logs',
      '2026-01-01.jsonl',
    ))
    const second = readFileSync(join(
      home,
      'logs',
      '2026-01-02.jsonl',
    ))
    expect(first.byteLength).toBeGreaterThan(0)
    expect(second.byteLength).toBeGreaterThan(0)
    expect(first.byteLength + second.byteLength).toBeLessThanOrEqual(4000)
  },
)

test(
  'debug performance reports how long grey bubbles, waiting badges and chat opens lasted, and which were slow',
  async () => {
    const titan = await othrys.titan()
    const send = ({
      operation,
      ms,
    }: {
      operation: string
      ms: number
    }) => ({
      operation,
      titanId: titan.id,
      messageId: `message-${ms}`,
      ms,
      connection: 'remote',
      visibility: 'visible',
      status: operation === 'page.send-turn' ? 'waiting' : undefined,
    })
    const open = ({
      status,
      ms,
    }: {
      status: string
      ms: number
    }) => ({
      operation: 'page.chat-open',
      titanId: titan.id,
      status,
      ms,
      messages: 40,
      connection: 'local',
      visibility: 'visible',
    })
    logPageLines({
      value: [
        ...[
          100,
          200,
          300,
          400,
          500,
          600,
          700,
          5000,
          9000,
          12000,
        ].map(ms => send({
          operation: 'page.send-ack',
          ms,
        })),
        send({
          operation: 'page.send-turn',
          ms: 7000,
        }),
        {
          operation: 'page.send-ack',
          titanId: titan.id,
          ms: 15000,
        },
        open({
          status: 'switch',
          ms: 300,
        }),
        open({
          status: 'switch',
          ms: 8000,
        }),
        open({
          status: 'load',
          ms: 2000,
        }),
      ],
    })
    await flushLogs()
    const result = await othrysCommand({
      args: [
        'debug',
        'performance',
        '--titan',
        titan.id,
        '--json',
      ],
      env: process.env,
    })
    const report = JSON.parse(result.stdout)

    expect(report.sends).toEqual([
      {
        measure: 'grey bubble',
        count: 10,
        p50Ms: 600,
        p90Ms: 9000,
        maxMs: 12000,
      },
      {
        measure: 'waiting badge',
        count: 1,
        p50Ms: 7000,
        p90Ms: 7000,
        maxMs: 7000,
      },
    ])
    expect(report.slowSends.map((row: { messageId: string }) => row.messageId)).toEqual([
      'message-12000',
      'message-9000',
      'message-7000',
    ])
    expect(report.slowSends.at(-1)).toMatchObject({
      measure: 'waiting badge',
      connection: 'remote',
      visibility: 'visible',
      badge: 'waiting',
    })

    expect(report.chatOpens).toEqual([
      {
        measure: 'page load',
        count: 1,
        p50Ms: 2000,
        p90Ms: 2000,
        maxMs: 2000,
      },
      {
        measure: 'switch to Titan',
        count: 2,
        p50Ms: 8000,
        p90Ms: 8000,
        maxMs: 8000,
      },
    ])
    expect(report.slowChatOpens).toEqual([
      expect.objectContaining({
        measure: 'switch to Titan',
        ms: 8000,
        titanId: titan.id,
        messages: 40,
        connection: 'local',
        visibility: 'visible',
      }),
    ])
  },
)

test(
  'an owner message logs where its time went, without its words, also when Titan takes it during a running turn',
  async () => {
    const titan = await othrys.titan()
    await titan.owner({
      args: [
        'settings',
        'set',
        '--json',
        '{"logs":"on"}',
      ],
    })
    await until({
      what: 'the server applies On logging',
      check: () => logMode() === 'on',
    })
    const turn = othrys.claude.plan({
      titan: titan.id,
      hold: true,
      partial: 'working',
    })
    onTestFinished(() => turn.release())
    await titan.chat({ text: 'private hop probe words' })
    const recorded = await until({
      what: 'the owner message receipt and turn start',
      check: async () => {
        await flushLogs()

        const events = lines().filter(line => line.titanId === titan.id)
        const taken = events.find(line => line.operation === 'message.taken')

        if (!taken || !events.some(line => line.operation === 'turn.start' && line.sessionId === taken.sessionId)) {
          return undefined
        }

        return events
      },
    })
    const messages = recorded.filter(line => line.operation === 'message.hops')
    expect(messages).toHaveLength(1)
    const [hops] = messages
    expect(hops.correlationId).toEqual(expect.any(String))
    expect(hops.messageId).toBe(hops.correlationId)
    expect(recorded).toContainEqual(expect.objectContaining({
      operation: 'message.taken',
      correlationId: hops.correlationId,
      sessionId: hops.sessionId,
    }))
    expect(hops).toMatchObject({
      sentToTakenMs: expect.any(Number),
      takenToStartMs: expect.any(Number),
      ms: expect.any(Number),
      loopPeakMs: expect.any(Number),
    })
    expect(hops.ms).toBe(hops.sentToTakenMs + hops.takenToStartMs)
    expect(JSON.stringify(hops)).not.toContain('private hop probe words')

    await titan.owner({
      args: [
        'send',
        '--text',
        'private follow-up words',
      ],
    })
    const {
      followUp,
      events,
    } = await until({
      what: 'Titan to take the follow-up during the held turn',
      check: async () => {
        await flushLogs()
        const session = lines().filter(line => line.titanId === titan.id
          && line.sessionId === hops.sessionId)
        const receipts = session.filter(line => line.operation === 'message.taken')

        if (receipts.length < 2) {
          return undefined
        }

        return {
          followUp: receipts.at(-1),
          events: session,
        }
      },
    })
    const joined = events.filter(line => line.operation === 'message.hops'
      && line.correlationId === followUp.correlationId)
    expect(joined).toHaveLength(1)
    expect(joined[0].sentToTakenMs).toEqual(expect.any(Number))
    expect(joined[0].loopPeakMs).toEqual(expect.any(Number))
    expect(joined[0].ms).toBe(joined[0].sentToTakenMs)
    expect(joined[0]).not.toHaveProperty('takenToStartMs')
    expect(JSON.stringify(joined)).not.toContain('private follow-up words')
  },
)

test(
  'owner messages a recovery recap carries each log their own message.hops',
  async () => {
    const titan = await othrys.titan()
    await titan.owner({
      args: [
        'settings',
        'set',
        '--json',
        '{"logs":"on"}',
      ],
    })
    const sent: string[] = []
    await othrys.restart({
      whileStopped: async () => {
        await withWriter({
          titanId: titan.id,
          fn: ({ writer }) => applyDecision({
            writer,
            decision: operationEvent({
              state: writer.state,
              operation: {
                id: randomUUID(),
                kind: 'restart',
                state: 'started',
              },
              meta: {
                actor: 'othrys',
                at: new Date().toISOString(),
              },
            }),
          }),
        })

        for (const text of [
          'first carried request',
          'second carried request',
        ]) {
          const id = randomUUID()
          sent.push(id)
          await titanSend({
            titanId: titan.id,
            values: {
              text,
              'event-id': id,
            },
          })
        }
      },
    })
    const {
      hops,
      receipt,
    } = await until({
      what: 'the recovery recap receipt and a timing for each carried message',
      check: async () => {
        await flushLogs()

        const logged = lines().filter(line => line.titanId === titan.id)
        const hops = logged.filter(line => line.operation === 'message.hops')
        const receipt = logged.find(line => line.operation === 'message.taken'
          && line.correlationId === hops[0]?.correlationId)

        if (!receipt || hops.length < sent.length) {
          return undefined
        }

        return {
          hops,
          receipt,
        }
      },
    })
    expect(hops).toHaveLength(sent.length)
    expect(receipt.correlationId).toEqual(expect.any(String))

    for (const id of sent) {
      expect(hops).toContainEqual(expect.objectContaining({
        messageId: id,
        correlationId: receipt.correlationId,
        sessionId: receipt.sessionId,
      }))
    }
  },
)

test(
  'a second read of the events does not build their index again',
  async () => {
    const titan = await othrys.titan()
    await titan.owner({
      args: [
        'settings',
        'set',
        '--json',
        '{"logs":"on"}',
      ],
    })
    await until({
      what: 'the server applies On logging',
      check: () => logMode() === 'on',
    })
    const other = await othrys.titan()
    await other.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--title',
        'index probe',
      ],
    })
    await other.owner({
      args: [
        'task',
        'list',
      ],
    })
    const built = await until({
      what: 'an events.index line',
      check: async () => {
        await flushLogs()

        return lines().find(line => line.operation === 'events.index' && line.titanId === other.id)
      },
    })

    expect(built).toMatchObject({
      name: 'first',
      count: expect.any(Number),
      ms: expect.any(Number),
    })

    readEvents({ titanId: other.id })
    const requestId = randomUUID()
    await withLogRequest({
      requestId,
      run: async () => {
        readEvents({ titanId: other.id })
        await flushLogs()
      },
    })
    expect(lines().filter(line => line.requestId === requestId && line.operation === 'events.index')).toEqual([])
  },
)

test(
  'the check for messages to send again reads the log only for a task that is still open',
  () => {
    const agent = {
      host: 'othrys',
      provider: 'claude-code',
      sessionId: 'worker',
    }
    const task = {
      id: 'task',
      agent,
      steeringGeneration: 1,
      attention: [],
      links: [],
      replies: [
        {
          id: 'message',
          state: 'failed',
        },
      ],
    }
    const events = vi.fn(() => [])
    const reasons = ({ card }: { card: object }) => recoveryCandidates({
      state: {
        ...emptyTitan(),
        cards: { task: card },
      } as unknown as TitanState,
      sessions: [
        {
          sessionId: 'claude-code:worker',
          taskId: 'task',
          generation: 1,
          attached: true,
          work: {},
        },
      ] as unknown as NativeHealth[],
      lazyEvents: events,
      enabled: true,
      now: 0,
    }).map(({ reason }) => reason)

    expect(reasons({
      card: {
        ...task,
        outcome: { state: 'done' },
      },
    })).toEqual(['task is held or no longer active'])
    expect(events).not.toHaveBeenCalled()

    expect(reasons({ card: task })).toEqual(['the original assignment is not current'])
    expect(events).toHaveBeenCalledOnce()
  },
)
