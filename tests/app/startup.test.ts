// Runs for: apps/server/app, apps/server/connection, apps/server/diagnostics, apps/server/store
import { closeNativeHomes } from '#store/native-home.ts'
import { startServer } from '#app/server-daemon.ts'
import { titanDir } from '#store/home-migration.ts'
import { flushLogs } from '#diagnostics/diagnostics.ts'
import { logFiles } from '#diagnostics/log-files.ts'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeAll, expect, test } from 'vitest'
import { startOthrys, until, type Othrys } from '../setup/othrys.ts'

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
  'startup phases precede a summary and first page and live milestones appear once',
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
    const folder = titan.folder({ name: 'startup-worker' })
    await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--title',
        'Startup probe',
        '--key',
        'startup-probe',
        '--folder',
        folder,
      ],
    })
    const task = await titan.task({ key: 'startup-probe' })
    othrys.claude.plan({
      titan: titan.id,
      match: ({ text }) => text.includes('<othrys-worker'),
      reply: 'Recovered.',
      hold: true,
    })
    await titan.owner({
      args: [
        'task',
        'start',
        'startup-probe',
      ],
    })
    const worker = await titan.agent({ cwd: folder })
    othrys.claude.plan({
      titan: titan.id,
      text: 'startup diagnostics probe',
      reply: 'Recovered.',
      hold: true,
    })
    await titan.chat({ text: 'startup diagnostics probe' })
    const previous = lines().findLast(line => line.operation === 'startup.summary')?.correlationId
    await othrys.restart({
      whileStopped: async () => {
        await closeNativeHomes()
      },
    })
    await until({
      what: 'startup summary and Titan resume to be logged',
      check: async () => {
        await flushLogs()
        const logged = lines()
        const summary = logged.findLast(line => line.operation === 'startup.summary'
          && line.correlationId !== previous)

        const titanResumed = logged.some(line => line.correlationId === summary?.correlationId
          && line.operation === 'startup.phase'
          && line.name === 'session.resume'
          && line.taskId === '$titan')

        return summary !== undefined && titanResumed
      },
    })
    const url = `http://127.0.0.1:${othrys.port()}/titan/default/`
    const firstResponse = await fetch(url)
    const secondResponse = await fetch(url)
    expect(firstResponse.status).toBe(200)
    expect(secondResponse.status).toBe(200)
    const page = await titan.page()
    await page.close()
    const secondPage = await titan.page()
    await secondPage.close()
    await flushLogs()
    const summary = lines().findLast(line => line.operation === 'startup.summary')
    const startup = lines().filter(line => line.correlationId === summary?.correlationId)
    expect(startup).toContainEqual(expect.objectContaining({
      name: 'titan.open',
      titanId: titan.id,
    }))
    expect(startup).toContainEqual(expect.objectContaining({
      name: 'session.reattach',
      sessionId: expect.stringContaining(worker.id),
    }))
    expect(startup).toContainEqual(expect.objectContaining({
      name: 'session.resume',
      taskId: task.id,
    }))
    expect(startup).toContainEqual(expect.objectContaining({
      name: 'session.resume',
      taskId: '$titan',
    }))

    expect(summary).toMatchObject({
      status: 'ready',
      ms: expect.any(Number),
      slowest: expect.any(Array),
    })
    expect(summary.slowest).toHaveLength(10)

    const summaryIndex = startup.findIndex(line => line.operation === 'startup.summary')
    const completedMounts = startup.slice(
      0,
      summaryIndex,
    ).filter(line => line.operation === 'startup.phase' && line.name === 'titan.open')
    expect(completedMounts).toContainEqual(expect.objectContaining({ titanId: titan.id }))

    for (const [
      index,
      phase,
    ] of summary.slowest.entries()) {
      if (index > 0) {
        expect(phase.ms).toBeLessThanOrEqual(summary.slowest[index - 1].ms)
      }
    }

    for (const name of [
      'process.bootstrap',
      'settings.load',
      'home.load',
      'http.listen',
      'titan.open',
      'titan.hold',
      'titan.setup',
      'titan.watch',
      'titan.recover',
    ]) {
      expect(startup).toContainEqual(expect.objectContaining({
        operation: 'startup.phase',
        name,
        ms: expect.any(Number),
        correlationId: summary.correlationId,
      }))
    }

    for (const name of [
      'log.read',
      'log.replay',
    ]) {
      expect(startup).toContainEqual(expect.objectContaining({
        operation: 'startup.phase',
        name,
        file: expect.any(String),
        bytes: expect.any(Number),
      }))
    }

    if (process.platform === 'darwin') {
      expect(startup).toContainEqual(expect.objectContaining({
        operation: 'startup.phase',
        name: 'boot.identity',
        ms: expect.any(Number),
      }))
      expect(summary).toMatchObject({
        bootId: expect.stringMatching(/^\d+$/),
        firstAfterBoot: false,
      })
    }

    for (const name of [
      'page.first',
      'live.first',
    ]) {
      expect(startup.filter(line => line.name === name)).toHaveLength(1)
    }

    const bootstrap = startup.find(line => line.name === 'process.bootstrap')
    const settings = startup.find(line => line.name === 'settings.load')
    const home = startup.find(line => line.name === 'home.load')
    expect(bootstrap.at <= settings.at && settings.at <= home.at).toBe(true)

    await othrys.stop()

    try {
      const cancelling = await startServer({
        port: 0,
        query: othrys.claude.query,
        spawnCodex: othrys.codex.spawnCodex,
      })
      await cancelling.close()
      await flushLogs()
      expect(lines().findLast(line => line.operation === 'startup.summary')).toMatchObject({
        status: 'cancelled',
        level: 'info',
      })
    } finally {
      await othrys.start()
    }

    const path = join(
      titanDir({ titanId: 'default' }),
      'titan.log',
    )
    const original = readFileSync(
      path,
      'utf8',
    )
    await titan.owner({
      args: [
        'settings',
        'set',
        '--json',
        '{"logs":"off"}',
      ],
    })

    try {
      await expect(othrys.restart({
        whileStopped: async () => {
          await closeNativeHomes()
          writeFileSync(
            path,
            'corrupt startup log\n',
          )
        },
      })).rejects.toThrow()
      await flushLogs()
      expect(lines().findLast(line => line.operation === 'startup.summary')).toMatchObject({
        status: 'failed',
        level: 'error',
        ms: expect.any(Number),
      })
    } finally {
      writeFileSync(
        path,
        original,
      )
      await closeNativeHomes()
      await othrys.start()
    }
  },
)
