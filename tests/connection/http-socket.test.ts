// Runs for: apps/server/app, apps/server/connection, apps/server/cli, apps/server/store, apps/server/runner, apps/server/programs, apps/server/setup, apps/server/upgrade
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { request } from 'node:http'
import { dirname, join } from 'node:path'
import { expect, onTestFinished, test } from 'vitest'
import { readHomeServer } from '#app/server-state.ts'
import { othrysHome } from '#store/paths.ts'
import { updateDesktopService } from '#setup/desktop.ts'
import { serviceFile } from '#setup/service.ts'
import { restartInstall } from '#upgrade/restart.ts'
import { CLI, othrys, until } from '../setup/othrys.ts'
import { gone, heardWith, letGo, startWithRunnerAgents } from '../setup/runner-agents.ts'
import { editSettings } from '../setup/settings-file.ts'

test(
  'HTTP, local commands and a stand-in runner use Unix sockets and clean up on stop',
  async () => {
    const initial = await startWithRunnerAgents()
    const titanId = 'socket-test'
    await initial.titan({ id: titanId })
    await initial.stop()
    const socket = join(
      othrysHome(),
      'http.sock',
    )
    const child = spawn(
      process.execPath,
      [
        CLI,
        'serve',
        '--titan',
        titanId,
        '--http-socket',
        socket,
        '--port',
        '0',
        '--json',
      ],
      {
        stdio: [
          'ignore',
          'pipe',
          'pipe',
        ],
      },
    )
    let output = ''
    let errors = ''
    child.stdout.on(
      'data',
      chunk => output += String(chunk),
    )
    child.stderr.on(
      'data',
      chunk => errors += String(chunk),
    )
    const exited = new Promise<void>(resolve => child.once(
      'exit',
      () => resolve(),
    ))
    onTestFinished(async () => {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill('SIGTERM')
      }

      await exited
    })

    await until({
      what: 'the HTTP socket server to finish startup',
      check: () => {
        if (child.exitCode !== null) {
          throw new Error(`HTTP socket server exited before startup: ${errors}`)
        }

        return output.split('\n').slice(
          0,
          -1,
        )
          .some(line => line.startsWith('{"server":"running"'))
      },
    })
    const health = await new Promise<{
      pid: number
      titans: string[]
    }>((
      resolve,
      reject,
    ) => {
      const probe = request(
        {
          socketPath: socket,
          path: '/health',
          headers: { host: '127.0.0.1:0' },
        },
        response => {
          let body = ''
          response.setEncoding('utf8')
          response.on(
            'data',
            chunk => body += String(chunk),
          )
          response.on(
            'error',
            reject,
          )
          response.on(
            'end',
            () => {
              try {
                resolve(JSON.parse(body) as {
                  pid: number
                  titans: string[]
                })
              } catch (error) {
                reject(error)
              }
            },
          )
        },
      )
      probe.on(
        'error',
        reject,
      )
      probe.end()
    })
    expect(health).toMatchObject({
      pid: child.pid,
      titans: expect.arrayContaining([titanId]),
    })
    expect(await readHomeServer()).toMatchObject({
      pid: child.pid,
      httpSocket: socket,
    })
    onTestFinished(async () => {
      const current = await readHomeServer()

      if (current?.httpSocket === socket && current.pid !== child.pid) {
        process.kill(
          current.pid,
          'SIGTERM',
        )
        await gone({ pid: current.pid })
      }
    })
    editSettings({
      change: ({ document }) => {
        document.global.desktopUpdates = true
      },
    })
    const service = serviceFile()
    const definition = 'a scratch desktop-owned service'
    mkdirSync(
      dirname(service.path),
      { recursive: true },
    )
    writeFileSync(
      service.path,
      definition,
    )
    const marker = join(
      othrysHome(),
      'desktop-service.json',
    )
    writeFileSync(
      marker,
      JSON.stringify({
        [process.platform === 'linux' ? 'unit' : 'plist']: definition,
        node: process.execPath,
        cli: CLI,
      }),
    )
    expect(await updateDesktopService({
      node: process.execPath,
      cli: CLI,
    })).toBe('unchanged')
    rmSync(marker)
    rmSync(service.path)
    const command = await othrys({
      args: [
        'usage',
        '--kept',
        '--json',
      ],
      env: process.env,
    })
    expect(command.stderr).toBe('')
    expect(command.status).toBe(0)
    expect(JSON.parse(command.stdout)).toBeTypeOf('object')
    const check = await othrys({
      args: [
        'setup',
        'check',
        '--titan',
        titanId,
        '--json',
      ],
      env: process.env,
    })
    expect(JSON.parse(check.stdout).runner).toBeTypeOf('string')

    const held = `${socket}.held`
    const missed = join(
      othrysHome(),
      'socket-missed',
    )
    renameSync(
      socket,
      held,
    )
    const retry = spawn(
      process.execPath,
      [
        '--import',
        join(
          import.meta.dirname,
          '../setup/fixtures/note-socket-miss.mjs',
        ),
        CLI,
        'usage',
        '--kept',
        '--json',
      ],
      {
        env: {
          ...process.env,
          OTHRYS_SOCKET_MISS_FILE: missed,
        },
        stdio: [
          'ignore',
          'pipe',
          'pipe',
        ],
      },
    )
    let retryErrors = ''
    retry.stderr.on(
      'data',
      chunk => retryErrors += String(chunk),
    )
    retry.stdout.resume()
    const retryEnded = new Promise<void>(resolve => retry.once(
      'exit',
      () => resolve(),
    ))
    onTestFinished(async () => {
      if (existsSync(held)) {
        renameSync(
          held,
          socket,
        )
      }

      if (retry.exitCode === null && retry.signalCode === null) {
        retry.kill('SIGTERM')
      }

      await retryEnded
    })
    await until({
      what: 'a command to observe the missing Unix endpoint before reconnecting',
      check: () => existsSync(missed),
    })
    renameSync(
      held,
      socket,
    )
    await retryEnded
    expect(retryErrors).toBe('')
    expect(retry.exitCode).toBe(0)

    const text = 'Use the private runner socket [hold:socket-turn]'
    const sent = await othrys({
      args: [
        'send',
        '--titan',
        titanId,
        '--text',
        text,
        '--json',
      ],
      env: process.env,
    })
    expect(sent.stderr).toBe('')
    expect(sent.status).toBe(0)
    const agent = await until({
      what: 'the stand-in runner to receive its turn',
      check: () => heardWith({ text })[0],
    })
    expect(agent.parent).not.toBe(child.pid)
    const runners = join(
      othrysHome(),
      'runner',
    )
    const descriptors = readdirSync(
      runners,
      {
        recursive: true,
        encoding: 'utf8',
      },
    )
      .filter(file => file.endsWith('running.json'))
      .map(file => JSON.parse(readFileSync(
        join(
          runners,
          file,
        ),
        'utf8',
      )) as {
        pid: number
        url: string
      })
    const descriptor = descriptors.find(entry => entry.pid === agent.parent)
    expect(descriptor).toBeDefined()
    expect(new URL(descriptor!.url).protocol).toBe('unix:')
    await restartInstall({
      root: join(
        import.meta.dirname,
        '../..',
      ),
    })
    await exited
    expect(child.exitCode).toBe(0)
    const restarted = await readHomeServer()
    expect(restarted?.pid).not.toBe(child.pid)
    expect(restarted?.httpSocket).toBe(socket)
    letGo({ hold: 'socket-turn' })
    const finished = join(
      othrysHome(),
      'finished-native.jsonl',
    )
    const finishedTurns = () => existsSync(finished)
      ? readFileSync(
        finished,
        'utf8',
      ).split('\n')
        .filter(Boolean)
        .map(line => JSON.parse(line) as { text: string })
        .filter(row => row.text.includes(text))
      : []
    await until({
      what: 'the stand-in turn to finish',
      check: () => finishedTurns().length > 0,
    })
    expect(finishedTurns()).toHaveLength(1)
    expect(heardWith({ text })).toHaveLength(1)

    process.kill(
      restarted!.pid,
      'SIGTERM',
    )
    await gone({ pid: restarted!.pid })
    expect(existsSync(socket)).toBe(false)
    await gone({ pid: agent.parent })
  },
)
