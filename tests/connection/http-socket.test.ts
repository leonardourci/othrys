// Runs for: apps/server/app, apps/server/connection, apps/server/cli, apps/server/store
import { spawn } from 'node:child_process'
import { existsSync, renameSync } from 'node:fs'
import { request } from 'node:http'
import { join } from 'node:path'
import { expect, onTestFinished, test } from 'vitest'
import { readHomeServer } from '#app/server-state.ts'
import { othrysHome } from '#store/paths.ts'
import { CLI, othrys, startOthrys, until } from '../setup/othrys.ts'

test(
  'HTTP health and local commands use the recorded Unix socket, which is removed on stop',
  async () => {
    const initial = await startOthrys()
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

    child.kill('SIGTERM')
    await exited
    expect(child.exitCode).toBe(0)
    expect(existsSync(socket)).toBe(false)
  },
)
