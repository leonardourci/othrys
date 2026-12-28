// Runs for: apps/server/runner, apps/server/programs, apps/server/store
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs'
import { connect } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, onTestFinished, test } from 'vitest'
import { localToken } from '#app/server-state.ts'
import { PROTOCOL } from '#runner/frames.ts'
import { openLink } from '#runner/link.ts'
import { othrysHome } from '#store/paths.ts'
import { localSocket, programAddress } from '#store/local-socket.ts'
import { until } from '../setup/othrys.ts'

test(
  'a loopback program address keeps HTTP default-port normalization',
  () => {
    expect(programAddress({ value: 'http://127.0.0.1:80' }).connection).toEqual({
      host: '127.0.0.1',
      port: 80,
    })
  },
)

test(
  'a local socket path must be absolute, inside the home and short enough for macOS',
  () => {
    const home = othrysHome()
    mkdirSync(
      home,
      { recursive: true },
    )

    expect(() => localSocket({ path: 'runner.sock' })).toThrow('absolute')
    expect(() => localSocket({
      path: join(
        tmpdir(),
        'outside-home.sock',
      ),
    })).toThrow('inside the Othrys home')
    expect(() => localSocket({
      path: join(
        home,
        `${'long-'.repeat(30)}.sock`,
      ),
    })).toThrow('100 bytes')
    expect(localSocket({
      path: join(
        home,
        'inside.sock',
      ),
    })).toBe(join(
      home,
      'inside.sock',
    ))
    const outside = mkdtempSync(join(
      tmpdir(),
      'outside-endpoint-',
    ))
    const target = join(
      outside,
      'endpoint.sock',
    )
    writeFileSync(
      target,
      '',
    )
    symlinkSync(
      outside,
      join(
        home,
        'outside-parent',
      ),
    )
    symlinkSync(
      target,
      join(
        home,
        'outside-endpoint.sock',
      ),
    )
    expect(() => localSocket({
      path: join(
        home,
        'outside-parent',
        'new.sock',
      ),
    }))
      .toThrow('inside the Othrys home')
    expect(() => localSocket({
      path: join(
        home,
        'outside-endpoint.sock',
      ),
    }))
      .toThrow('inside the Othrys home')
  },
)

test(
  'a standalone runner uses a Unix socket in its home, authenticates clients and removes the socket on shutdown',
  async () => {
    const home = othrysHome()
    mkdirSync(
      home,
      { recursive: true },
    )
    const token = localToken()
    const socket = join(
      home,
      'runner.sock',
    )
    const child = spawn(
      process.execPath,
      [
        join(
          import.meta.dirname,
          '../../dist/runner/program.js',
        ),
        '--version',
        'socket-test',
        '--socket',
        socket,
        '--exit-without-clients',
        '60',
        '--no-log-files',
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
    const links: ReturnType<typeof openLink>[] = []
    onTestFinished(async () => {
      for (const link of links) {
        link.close()
      }

      if (child.exitCode === null && child.signalCode === null) {
        child.kill('SIGTERM')
      }

      await exited
    })

    const address = await until({
      what: 'the standalone runner to bind its private socket',
      check: () => {
        if (child.exitCode !== null) {
          throw new Error(`Runner exited before binding: ${errors}`)
        }

        const line = output.split('\n').slice(
          0,
          -1,
        )
          .find(entry => entry.startsWith('{"url":'))

        return line ? (JSON.parse(line) as { url: string }).url : undefined
      },
    })
    const url = new URL(address)
    expect(url.protocol).toBe('unix:')
    expect(decodeURIComponent(url.pathname)).toBe(socket)

    const greet = ({ given }: { given: string }) => {
      const result = Promise.withResolvers<string>()
      const link = openLink({
        socket: connect({ path: socket }),
        onFrame: ({ frame }) => result.resolve(frame.type),
        onClose: () => result.resolve('closed'),
      })
      links.push(link)
      link.send({
        frame: {
          type: 'hello',
          protocol: PROTOCOL,
          token: given,
        },
      })

      return result.promise
    }

    expect(await greet({ given: 'another-home' })).toBe('closed')
    expect(await greet({ given: token })).toBe('welcome')

    for (const link of links) {
      link.close()
    }

    child.kill('SIGTERM')
    await exited
    expect(child.exitCode).toBe(0)
    expect(existsSync(socket)).toBe(false)
  },
)
