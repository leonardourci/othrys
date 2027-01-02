// Runs for: apps/server/programs, apps/server/voice, apps/voice-server, scripts/voice-server
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { afterAll, beforeAll, beforeEach, expect, onTestFinished, test } from 'vitest'
import { localToken } from '#app/server-state.ts'
import { processStart } from '#store/process-identity.ts'
import { startOthrys, until, type Othrys } from '../setup/othrys.ts'

const FIXTURE = readFileSync(
  join(
    import.meta.dirname,
    '../setup/fixtures/voice-server.mjs',
  ),
  'utf8',
)
let othrys: Othrys
let program: string
let programs: string

beforeAll(async () => {
  program = join(
    process.env.TMPDIR!,
    'voice-program.mjs',
  )
  programs = join(
    process.env.OTHRYS_HOME!,
    'voice/server',
  )
  process.env.OTHRYS_VOICE_SERVER = program
  process.env.VOICE_FIXTURE_PID = join(
    process.env.TMPDIR!,
    'voice-program.pid',
  )
  othrys = await startOthrys()
})
beforeEach(async () => {
  await othrys.stop()
  rmSync(
    program,
    { force: true },
  )
  rmSync(
    programs,
    {
      recursive: true,
      force: true,
    },
  )
  await othrys.start()
  await othrys.titan()
})
afterAll(async () => {
  await othrys.stop()
  delete process.env.OTHRYS_VOICE_SERVER
  delete process.env.VOICE_FIXTURE_PID
})

const call = ({
  path,
  ...options
}: { path: string } & RequestInit) => fetch(
  `http://127.0.0.1:${othrys.port()}/api/voice/${path}`,
  {
    ...options,
    headers: { authorization: `Bearer ${localToken()}` },
  },
)

test(
  'a build without the voice server says so to the page and in `othrys voice status`, and refuses a recording',
  async () => {
    const problem = `This Othrys build has no voice server for ${process.platform} ${process.arch}.`
    expect(await (await call({ path: 'status' })).json()).toMatchObject({
      phase: 'missing',
      error: problem,
      capabilities: { download: false },
    })
    const titan = await othrys.titan()
    expect(await titan.owner({
      args: [
        'voice',
        'status',
      ],
    })).toMatchObject({
      voice: {
        model: { installed: false },
        error: problem,
      },
    })
    const form = new FormData()
    form.set(
      'audio',
      new Blob(['fixture-audio']),
      'recording.webm',
    )
    const refused = await call({
      path: 'transcribe',
      method: 'POST',
      body: form,
    })
    expect(refused.status).toBe(503)
    expect(await refused.json()).toMatchObject({ error: problem })
  },
)

test(
  'rejected voice processes stay untouched, a restart keeps an unchanged server, and a changed build replaces it and clears old downloads',
  async () => {
    const downloaded = join(
      programs,
      `${process.platform}-${process.arch}`,
    )
    const build = ({ source }: { source: string }) => writeFileSync(
      program,
      source,
      { mode: 0o755 },
    )

    const running = async () => {
      expect(await (await call({ path: 'status' })).json()).toMatchObject({ model: { name: 'Fixture voice server' } })

      return Number(readFileSync(
        process.env.VOICE_FIXTURE_PID!,
        'utf8',
      ))
    }

    build({ source: FIXTURE })
    mkdirSync(
      join(
        downloaded,
        'f'.repeat(64),
      ),
      { recursive: true },
    )

    const stranger = spawn(
      process.execPath,
      [
        '--eval',
        "process.on('message', () => process.send('alive'))",
      ],
      {
        stdio: [
          'ignore',
          'ignore',
          'ignore',
          'ipc',
        ],
      },
    )
    let contacts = 0
    const endpoint = createServer((
      _request,
      response,
    ) => {
      contacts++
      response.writeHead(
        200,
        { 'content-type': 'application/json' },
      ).end('{}')
    })

    const closeEndpoint = async () => {
      endpoint.closeAllConnections()
      await new Promise<void>(resolve => endpoint.close(() => resolve()))
    }

    const stopStranger = async () => {
      if (stranger.pid && stranger.exitCode === null && stranger.signalCode === null) {
        stranger.kill()
        await until({
          what: 'the test-owned unrelated process to exit',
          check: () => stranger.exitCode !== null || stranger.signalCode !== null,
        })
      }
    }

    onTestFinished(async () => {
      const cleaned = await Promise.allSettled([
        othrys.stop(),
        closeEndpoint(),
        stopStranger(),
      ])
      const failed = cleaned.find(result => result.status === 'rejected')

      if (failed) {
        throw failed.reason
      }
    })
    await once(
      stranger,
      'spawn',
    )
    await new Promise<void>(resolve => endpoint.listen(
      0,
      '127.0.0.1',
      resolve,
    ))
    const address = endpoint.address()

    if (!address || typeof address === 'string') {
      throw new Error('The unrelated program endpoint has no port')
    }

    const start = await processStart({ pid: stranger.pid! })
    expect(start).toBeDefined()
    const record = {
      pid: stranger.pid!,
      start: start!,
      home: realpathSync(process.env.OTHRYS_HOME!),
      url: `http://127.0.0.1:${address.port}`,
      checksum: createHash('sha256').update(FIXTURE)
        .digest('hex'),
    }
    const otherHome = join(
      process.env.TMPDIR!,
      'another-voice-home',
    )
    mkdirSync(
      otherHome,
      { recursive: true },
    )

    const alive = async () => {
      let answer: unknown

      // eslint-disable-next-line othrys/object-params -- Node's message listener receives the IPC value directly.
      const receive = (message: unknown) => {
        answer = message
      }

      stranger.once(
        'message',
        receive,
      )

      try {
        expect(stranger.connected).toBe(true)
        stranger.send(
          'ping',
          // eslint-disable-next-line othrys/object-params -- Node's send callback receives a positional error.
          error => {
            if (error) {
              answer = error.message
            }
          },
        )
        await until({
          what: 'the unrelated program to answer after Othrys leaves it alone',
          check: () => {
            const exited = stranger.exitCode !== null || stranger.signalCode !== null

            return answer !== undefined || exited
          },
        })
        expect(answer).toBe('alive')
      } finally {
        stranger.off(
          'message',
          receive,
        )
      }
    }

    const rejected = async ({ saved }: { saved: typeof record }) => {
      await othrys.stop()
      mkdirSync(
        programs,
        { recursive: true },
      )
      writeFileSync(
        join(
          programs,
          'running.json',
        ),
        JSON.stringify(saved),
      )
      await othrys.start()
      await othrys.restart()
      await othrys.stop()
      expect(contacts).toBe(0)
      await alive()
      await othrys.start()
      await (await call({ path: 'status' })).arrayBuffer()
      expect(contacts).toBe(0)
      await alive()
      expect(await running()).not.toBe(stranger.pid)
    }

    await rejected({
      saved: {
        ...record,
        start: 'another process start',
      },
    })
    await rejected({
      saved: {
        ...record,
        home: realpathSync(otherHome),
      },
    })
    await rejected({
      saved: {
        ...record,
        url: `http://localhost:${address.port}`,
      },
    })

    const first = await running()
    expect(existsSync(downloaded)).toBe(false)
    await othrys.restart()
    expect(await running()).toBe(first)

    const next = `${FIXTURE}\n// The next build.\n`
    build({ source: next })
    await othrys.restart()
    expect(await running()).not.toBe(first)
    expect(() => process.kill(
      first,
      0,
    )).toThrow('ESRCH')
    expect(readFileSync(
      join(
        programs,
        'othrys-voice-server',
      ),
      'utf8',
    )).toBe(next)
  },
)
