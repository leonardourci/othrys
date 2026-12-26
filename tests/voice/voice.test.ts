// Runs for: apps/server/cli/version-name.ts, apps/server/programs, apps/server/voice, apps/voice-server, apps/web/src/voice
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { flushLogs, logMode } from '#diagnostics/diagnostics.ts'
import { logFiles } from '#diagnostics/log-files.ts'
import { DEFAULT_VOICE, VOICE_MODEL } from '#voice/model.ts'
import { trackDictations } from '#voice/dictations.ts'
import { beforeAll, expect, onTestFinished, test } from 'vitest'
import { createServer, request } from 'node:http'
import { localToken } from '#app/server-state.ts'
import { useFakeClock } from '../setup/clock.ts'
import { editSettings } from '../setup/settings-file.ts'
import { startOthrys, until, type Othrys } from '../setup/othrys.ts'

function killFixture({ pid }: { pid: number }) {
  try {
    process.kill(pid)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ESRCH') {
      throw error
    }
  }
}

let server: Othrys
beforeAll(async () => {
  server = await startOthrys()
})

test(
  'voice requests require the installation token before starting or contacting an engine, and an unknown route returns 404 with it',
  async () => {
    for (const method of [
      'GET',
      'POST',
      'DELETE',
    ]) {
      const response = await fetch(
        `http://127.0.0.1:${server.port()}/api/voice/status`,
        { method },
      )
      expect(response.status).toBe(401)
    }

    expect((await fetch(
      `http://127.0.0.1:${server.port()}/api/voice/toString`,
      { headers: { authorization: `Bearer ${localToken()}` } },
    )).status).toBe(404)
  },
)

const FIXTURE = join(
  import.meta.dirname,
  '../setup/fixtures/voice-server.mjs',
)

const voiceStatus = async () => {
  const response = await fetch(
    `http://127.0.0.1:${server.port()}/api/voice/status`,
    { headers: { authorization: `Bearer ${localToken()}` } },
  )
  expect(response.status).toBe(200)

  return response.json()
}

const useOwnVoiceServer = async () => {
  editSettings({
    change: ({ document }) => {
      document.global.voice = DEFAULT_VOICE
    },
  })
  await until({
    what: 'managed voice settings',
    check: () => server.home().settings.settings.voice.serverUrl === '',
  })
}

test(
  'a build without the voice server says so to the page and in `othrys voice status`, and refuses a recording',
  async () => {
    const titan = await server.titan()
    process.env.OTHRYS_VOICE_SERVER = join(
      process.env.TMPDIR!,
      'no-voice-server',
    )
    onTestFinished(() => {
      delete process.env.OTHRYS_VOICE_SERVER
    })
    await useOwnVoiceServer()
    const problem = `This Othrys build has no voice server for ${process.platform} ${process.arch}.`
    expect(await voiceStatus()).toMatchObject({
      phase: 'missing',
      error: problem,
      capabilities: { download: false },
    })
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
    const refused = await fetch(
      `http://127.0.0.1:${server.port()}/api/voice/transcribe`,
      {
        method: 'POST',
        headers: { authorization: `Bearer ${localToken()}` },
        body: form,
      },
    )
    expect(refused.status).toBe(503)
    expect(await refused.json()).toMatchObject({ error: problem })
  },
)

test(
  '`othrys voice install` leaves a voice server the owner configured alone and says why',
  async () => {
    const serverUrl = 'http://127.0.0.1:9'

    const configure = async ({ url }: { url: string }) => {
      editSettings({
        change: ({ document }) => {
          document.global.voice = {
            ...DEFAULT_VOICE,
            serverUrl: url,
          }
        },
      })
      await until({
        what: 'the configured voice server',
        check: () => server.home().settings.settings.voice.serverUrl === url,
      })
    }

    onTestFinished(() => configure({ url: '' }))
    await configure({ url: serverUrl })
    const owner = await server.titan()
    const refused = await owner.ownerRefused({
      args: [
        'voice',
        'install',
      ],
    })
    expect(refused).toMatchObject({
      code: 'VALIDATION_ERROR',
      error: expect.stringContaining(serverUrl),
      help: [expect.stringContaining('Clear voice.serverUrl')],
    })
    expect(await owner.ownerRefused({
      args: [
        'voice',
        'status',
      ],
    })).toMatchObject({
      code: 'VOICE_UNAVAILABLE',
      error: expect.stringContaining('did not answer'),
    })
    expect(await owner.ownerRefused({
      args: [
        'voice',
        'remove',
      ],
    })).toMatchObject({
      code: 'VALIDATION_ERROR',
      error: expect.stringContaining('unknown voice action: remove'),
    })
  },
)

test(
  'a custom transcription server receives the selected model and language and returns its real text through Othrys',
  async () => {
    let statusResponse: string | undefined
    let failStatus = false
    const engine = createServer(async (
      req,
      res,
    ) => {
      if (req.url !== '/v1/audio/transcriptions') {
        if (failStatus) {
          res.writeHead(500).end(JSON.stringify({ error: 'PRIVATE_UPSTREAM_ERROR' }))

          return
        }

        res.writeHead(statusResponse === undefined ? 404 : 200).end(statusResponse ?? '{}')

        return
      }

      const chunks: Buffer[] = []

      for await (const chunk of req) {
        chunks.push(Buffer.from(chunk))
      }

      const form = await new Request(
        'http://localhost',
        {
          method: 'POST',
          headers: { 'content-type': req.headers['content-type']! },
          body: new Uint8Array(Buffer.concat(chunks)),
        },
      ).formData()
      const file = form.get('file')
      const correct = file instanceof File && file.name === 'recording.webm' && await file.text() === 'fixture-audio' && form.get('model') === 'my-engine' && form.get('language') === 'pt'
      res.writeHead(
        correct ? 200 : 400,
        { 'content-type': 'application/json' },
      ).end(JSON.stringify({ text: correct ? 'Voz reconhecida no servidor.' : 'wrong input' }))
    })
    await new Promise<void>(resolve => engine.listen(
      0,
      '127.0.0.1',
      resolve,
    ))
    onTestFinished(() => new Promise<void>(resolve => engine.close(() => resolve())))
    const address = engine.address() as { port: number }
    editSettings({
      change: ({ document }) => {
        document.global.voice = {
          serverUrl: `http://127.0.0.1:${address.port}`,
          model: 'my-engine',
          language: 'pt',
          idleUnload: 'min5',
        }
      },
    })
    await until({
      what: 'custom voice settings to reach the page',
      check: () => server.home().settings.settings.voice.model === 'my-engine',
    })
    const form = new FormData()
    form.set(
      'file',
      new Blob(
        ['fixture-audio'],
        { type: 'audio/webm' },
      ),
      'recording.webm',
    )
    const response = await fetch(
      `http://127.0.0.1:${server.port()}/api/voice/transcribe`,
      {
        method: 'POST',
        headers: { authorization: `Bearer ${localToken()}` },
        body: form,
      },
    )
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ text: 'Voz reconhecida no servidor.' })
    const optional = await fetch(
      `http://127.0.0.1:${server.port()}/api/voice/status`,
      { headers: { authorization: `Bearer ${localToken()}` } },
    )
    expect(await optional.json()).toMatchObject({
      phase: 'unloaded',
      capabilities: {
        warm: false,
        download: false,
      },
      model: { installed: true },
    })

    for (const invalid of [
      'not-json',
      '{}',
      '{"phase":"downloading","model":{"id":"my-engine","name":"My engine","filename":"model","bytes":100,"installed":false},"models":[],"downloadedBytes":1e999,"totalBytes":100}',
    ]) {
      statusResponse = invalid
      const invalidStatus = await fetch(
        `http://127.0.0.1:${server.port()}/api/voice/status`,
        { headers: { authorization: `Bearer ${localToken()}` } },
      )
      expect(invalidStatus.status).toBe(502)
    }

    failStatus = true
    const failed = await fetch(
      `http://127.0.0.1:${server.port()}/api/voice/status`,
      { headers: { authorization: `Bearer ${localToken()}` } },
    )
    expect(failed.status).toBe(500)
    await failed.json()
    await flushLogs()
    expect(logFiles().some(file => readFileSync(
      file.path,
      'utf8',
    ).includes('PRIVATE_UPSTREAM_ERROR'))).toBe(false)
  },
)

test(
  'a restart waits for a recording and its transcription, and no longer than a recording can be',
  () => {
    const started = Date.parse('2026-01-05T10:00:00Z')
    const clock = useFakeClock({
      now: '2026-01-05T10:00:00Z',
      dateOnly: true,
    })
    const after = ({ seconds }: { seconds: number }) => clock.set({
      at: new Date(started + seconds * 1000).toISOString(),
    })
    const dictations = trackDictations()
    expect(dictations.active()).toBe(false)

    dictations.recording({ lease: 'closed page' })
    after({ seconds: 59 })
    expect(dictations.active()).toBe(true)
    after({ seconds: 61 })
    expect(dictations.active()).toBe(false)

    dictations.recording({ lease: 'canceled' })
    dictations.recorded({
      lease: 'canceled',
      discarded: true,
    })
    expect(dictations.active()).toBe(false)

    dictations.recording({ lease: 'uploading' })
    dictations.recorded({
      lease: 'uploading',
      discarded: false,
    })
    expect(dictations.active()).toBe(true)
    const transcribed = dictations.transcribing()
    after({ seconds: 90 })
    expect(dictations.active()).toBe(true)
    transcribed()
    expect(dictations.active()).toBe(false)

    for (let seconds = 100; seconds < 700; seconds += 20) {
      after({ seconds })
      dictations.recording({ lease: 'left on' })
      expect(dictations.active()).toBe(true)
    }

    after({ seconds: 700 })
    dictations.recording({ lease: 'left on' })
    expect(dictations.active()).toBe(false)
  },
)

test(
  'the server reports itself busy while a page records or waits for its text, so an upgrade restarts after it',
  async () => {
    const heard = Promise.withResolvers<void>()
    const answer = Promise.withResolvers<void>()
    const model = {
      id: VOICE_MODEL,
      name: 'Fixture model',
      filename: 'model.gguf',
      bytes: 1,
      installed: true,
    }
    const engine = createServer(async (
      req,
      res,
    ) => {
      req.resume()

      if (req.url === '/v1/audio/transcriptions') {
        heard.resolve()
        await answer.promise
        res.end(JSON.stringify({ text: 'Kept through the upgrade.' }))

        return
      }

      res.end(JSON.stringify({
        phase: 'ready',
        lease: 'recording',
        model,
        models: [model],
        downloadedBytes: 0,
        totalBytes: 1,
      }))
    })
    await new Promise<void>(resolve => engine.listen(
      0,
      '127.0.0.1',
      resolve,
    ))
    onTestFinished(() => new Promise<void>(resolve => engine.close(() => resolve())))
    const serverUrl = `http://127.0.0.1:${(engine.address() as { port: number }).port}`
    editSettings({
      change: ({ document }) => {
        document.global.voice = {
          ...DEFAULT_VOICE,
          serverUrl,
        }
      },
    })
    await until({
      what: 'the fixture voice server selected',
      check: () => server.home().settings.settings.voice.serverUrl === serverUrl,
    })
    const authorization = `Bearer ${localToken()}`

    const warm = async ({ body }: { body: object }) => {
      const response = await fetch(
        `http://127.0.0.1:${server.port()}/api/voice/warm`,
        {
          method: 'POST',
          headers: {
            authorization,
            'content-type': 'application/json',
          },
          body: JSON.stringify(body),
        },
      )
      expect(response.status).toBe(200)
    }

    const busy = async () => (await (await fetch(`http://127.0.0.1:${server.port()}/health`)).json()).midTurn
    expect(await busy()).toBe(false)
    const form = new FormData()
    form.set(
      'audio',
      new Blob(
        ['fixture-audio'],
        { type: 'audio/webm' },
      ),
      'recording.webm',
    )
    const transcription = fetch(
      `http://127.0.0.1:${server.port()}/api/voice/transcribe`,
      {
        method: 'POST',
        headers: { authorization },
        body: form,
      },
    )
    await heard.promise
    expect(await busy()).toBe(true)
    answer.resolve()
    expect(await (await transcription).json()).toEqual({ text: 'Kept through the upgrade.' })
    await until({
      what: 'the transcription to stop holding a restart',
      check: async () => !await busy(),
    })
    await warm({ body: {} })
    expect(await busy()).toBe(true)
    await warm({
      body: {
        lease: 'recording',
        release: true,
        discard: true,
      },
    })
    expect(await busy()).toBe(false)
  },
)

test(
  'malformed recording and lease requests are rejected without contacting the engine',
  async () => {
    const malformed = await fetch(
      `http://127.0.0.1:${server.port()}/api/voice/transcribe`,
      {
        method: 'POST',
        headers: {
          authorization: `Bearer ${localToken()}`,
          'content-type': 'multipart/form-data; boundary=missing',
        },
        body: 'not a multipart recording',
      },
    )
    expect(malformed.status).toBe(400)
    const lease = await fetch(
      `http://127.0.0.1:${server.port()}/api/voice/warm`,
      {
        method: 'POST',
        headers: {
          authorization: `Bearer ${localToken()}`,
          'content-type': 'application/json',
        },
        body: '{',
      },
    )
    expect(lease.status).toBe(400)
  },
)

test(
  'Othrys starts the voice server on demand and again after a crash, finds it again after a restart and stops it when it stops for good',
  async () => {
    const record = join(
      process.env.TMPDIR!,
      'voice-sidecar.pid',
    )
    chmodSync(
      FIXTURE,
      0o755,
    )
    process.env.OTHRYS_VOICE_SERVER = FIXTURE
    process.env.VOICE_FIXTURE_PID = record
    await useOwnVoiceServer()
    editSettings({
      change: ({ document }) => {
        document.global.logs = 'on'
      },
    })
    await until({
      what: 'voice event logging enabled',
      check: () => logMode() === 'on',
    })
    let pid: number | undefined

    try {
      expect(await voiceStatus()).toMatchObject({
        phase: 'missing',
        model: { name: 'Fixture voice server' },
      })

      for (const [
        idleUnload,
        phase,
      ] of [
          [
            'never',
            'ready',
          ],
          [
            'immediately',
            'unloaded',
          ],
        ] as const) {
        editSettings({
          change: ({ document }) => {
            document.global.voice.idleUnload = idleUnload
          },
        })
        await until({
          what: 'the saved idle policy',
          check: () => server.home().settings.settings.voice.idleUnload === idleUnload,
        })
        expect(await voiceStatus()).toMatchObject({ phase })
      }

      await until({
        what: 'native voice events reach existing logs',
        check: async () => {
          await flushLogs()

          return logFiles().some(file => readFileSync(
            file.path,
            'utf8',
          ).includes('voice.transcription'))
        },
      })
      const readLogged = (): Record<string, unknown>[] => logFiles().flatMap(file => readFileSync(
        file.path,
        'utf8',
      ).trim()
        .split('\n')
        .filter(Boolean)
        .map(line => JSON.parse(line)))
      const logged = readLogged()
      expect(logged).toContainEqual(expect.objectContaining({
        operation: 'voice.model.load',
        ms: 125,
      }))
      expect(JSON.stringify(logged)).not.toContain('voice.unknown')
      expect(logged).toContainEqual(expect.objectContaining({
        operation: 'voice.transcription',
        audioSeconds: 10,
        decodeMs: 20,
        inferenceMs: 40,
      }))
      expect(logged).toContainEqual(expect.objectContaining({
        operation: 'voice.model.unload',
        action: 'discard',
      }))
      expect(JSON.stringify(logged)).not.toContain('PRIVATE_')
      pid = Number(readFileSync(
        record,
        'utf8',
      ))
      const slow = logged.find(line => line.operation === 'voice.transcription')
      expect(slow).toMatchObject({
        provider: 'voice-server',
        level: 'warn',
        pid: 4242,
      })
      const connected = logged.find(line => line.operation === 'voice.process.connect')
      expect(connected).toMatchObject({
        action: 'started',
        pid,
      })
      expect(Date.parse(String(slow?.at))).toBeLessThan(Date.parse(String(connected?.at)))
      expect(logged).toContainEqual(expect.objectContaining({
        operation: 'voice.error',
        action: 'transcribe',
        level: 'error',
        code: 'IO_NOTFOUND',
      }))
      process.kill(
        pid,
        'SIGUSR2',
      )
      await until({
        what: 'Othrys to listen to the voice server again without a request',
        check: async () => {
          await flushLogs()

          return readLogged().some(line => line.operation === 'voice.process.connect' && line.action === 'found')
        },
      })
      rmSync(record)
      await server.restart()
      expect(await voiceStatus()).toMatchObject({ model: { name: 'Fixture voice server' } })
      expect(existsSync(record)).toBe(false)
      process.kill(
        pid,
        0,
      )
      const crashed = pid
      process.kill(
        crashed,
        'SIGKILL',
      )
      await until({
        what: 'a request to start the voice server again after its crash',
        check: async () => {
          await fetch(
            `http://127.0.0.1:${server.port()}/api/voice/status`,
            { headers: { authorization: `Bearer ${localToken()}` } },
          )

          return existsSync(record)
        },
      })
      expect(await voiceStatus()).toMatchObject({ model: { name: 'Fixture voice server' } })
      pid = Number(readFileSync(
        record,
        'utf8',
      ))
      const programs = new Map<unknown, string>([
        [
          crashed,
          'first',
        ],
        [
          pid,
          'second',
        ],
      ])
      await server.stop()
      await until({
        what: 'the managed voice program to exit',
        check: () => {
          try {
            process.kill(
              pid!,
              0,
            )

            return false
          } catch {
            return true
          }
        },
      })
      expect(readLogged().filter(line => /^voice\.process\./.test(String(line.operation)))
        .map(line => `${line.operation} ${line.action} ${programs.get(line.pid)}`)).toEqual([
        'voice.process.connect started first',
        'voice.process.end undefined undefined',
        'voice.process.connect found first',
        'voice.process.leave kept first',
        'voice.process.connect found first',
        'voice.process.end undefined undefined',
        'voice.process.connect started second',
        'voice.process.leave stopped second',
      ])
      expect(readLogged()).toContainEqual(expect.objectContaining({
        operation: 'voice.server.stop',
        action: 'signal',
      }))
      pid = undefined
    } finally {
      await server.stop()

      if (pid) {
        killFixture({ pid })
      }

      delete process.env.OTHRYS_VOICE_SERVER
      delete process.env.VOICE_FIXTURE_PID
      await server.start()
    }
  },
)

test(
  'a restart keeps an unchanged voice server running, and a build with another one replaces it and clears what older versions downloaded',
  async () => {
    const original = readFileSync(
      FIXTURE,
      'utf8',
    )
    const program = join(
      process.env.TMPDIR!,
      'voice-program.mjs',
    )
    const record = join(
      process.env.TMPDIR!,
      'voice-program.pid',
    )
    const servers = join(
      process.env.OTHRYS_HOME!,
      'voice/server',
    )
    const downloaded = join(
      servers,
      `${process.platform}-${process.arch}`,
    )
    writeFileSync(
      program,
      original,
      { mode: 0o755 },
    )
    mkdirSync(
      join(
        downloaded,
        'f'.repeat(64),
      ),
      { recursive: true },
    )
    process.env.OTHRYS_VOICE_SERVER = program
    process.env.VOICE_FIXTURE_PID = record
    await useOwnVoiceServer()

    const running = async () => {
      expect(await voiceStatus()).toMatchObject({ model: { name: 'Fixture voice server' } })

      return Number(readFileSync(
        record,
        'utf8',
      ))
    }

    try {
      const first = await running()
      expect(existsSync(downloaded)).toBe(false)
      await server.restart()
      expect(await running()).toBe(first)
      writeFileSync(
        program,
        `${original}\n// The next build.\n`,
      )
      await server.restart()
      expect(await running()).not.toBe(first)
      expect(() => process.kill(
        first,
        0,
      )).toThrow('ESRCH')
      expect(readFileSync(
        join(
          servers,
          'othrys-voice-server',
        ),
        'utf8',
      )).toContain('// The next build.')
    } finally {
      await server.stop()
      delete process.env.OTHRYS_VOICE_SERVER
      delete process.env.VOICE_FIXTURE_PID
      rmSync(
        servers,
        { recursive: true },
      )
      await server.start()
    }
  },
)

test(
  'an in-flight recording uses one server/model snapshot when settings change during upload',
  async () => {
    const start = async ({ name }: { name: string }) => {
      const engine = createServer(async (
        req,
        res,
      ) => {
        const chunks: Buffer[] = []

        for await (const chunk of req) {
          chunks.push(Buffer.from(chunk))
        }

        const form = await new Request(
          'http://localhost',
          {
            method: 'POST',
            headers: { 'content-type': req.headers['content-type']! },
            body: new Uint8Array(Buffer.concat(chunks)),
          },
        ).formData()
        const correct = form.get('model') === name
        res.writeHead(
          correct ? 200 : 400,
          { 'content-type': 'application/json' },
        ).end(JSON.stringify({ text: name }))
      })
      await new Promise<void>(resolve => engine.listen(
        0,
        '127.0.0.1',
        resolve,
      ))
      onTestFinished(() => new Promise<void>(resolve => engine.close(() => resolve())))

      return `http://127.0.0.1:${(engine.address() as { port: number }).port}`
    }

    const first = await start({ name: 'first' })
    const second = await start({ name: 'second' })
    editSettings({
      change: ({ document }) => {
        document.global.voice = {
          ...DEFAULT_VOICE,
          serverUrl: first,
          model: 'first',
        }
      },
    })
    await until({
      what: 'first voice server selected',
      check: () => server.home().settings.settings.voice.serverUrl === first,
    })
    const body = Buffer.from('--recording\r\nContent-Disposition: form-data; name="audio"; filename="clip.webm"\r\nContent-Type: audio/webm\r\n\r\nfixture-audio\r\n--recording--\r\n')
    const uploading = request(
      `http://127.0.0.1:${server.port()}/api/voice/transcribe`,
      {
        method: 'POST',
        headers: {
          authorization: `Bearer ${localToken()}`,
          expect: '100-continue',
          'content-type': 'multipart/form-data; boundary=recording',
          'content-length': body.byteLength,
        },
      },
    )
    onTestFinished(() => {
      uploading.destroy()
    })
    const accepted = new Promise<void>((
      resolve,
      reject,
    ) => {
      uploading.once(
        'continue',
        resolve,
      )
      uploading.once(
        'error',
        reject,
      )
    })
    const response = new Promise<{
      status: number
      body: string
    }>((
      resolve,
      reject,
    ) => {
      uploading.once(
        'response',
        res => {
          const chunks: Buffer[] = []
          res.on(
            'data',
            (chunk: Buffer) => chunks.push(chunk),
          )
          res.on(
            'end',
            () => resolve({
              status: res.statusCode!,
              body: Buffer.concat(chunks).toString(),
            }),
          )
          res.on(
            'error',
            reject,
          )
        },
      )
      uploading.once(
        'error',
        reject,
      )
    })
    uploading.flushHeaders()
    await accepted
    editSettings({
      change: ({ document }) => {
        document.global.voice = {
          ...DEFAULT_VOICE,
          serverUrl: second,
          model: 'second',
        }
      },
    })
    await until({
      what: 'second voice server selected during the upload',
      check: () => server.home().settings.settings.voice.serverUrl === second,
    })
    uploading.end(body)
    const result = await response
    expect(result.status).toBe(200)
    expect(JSON.parse(result.body)).toEqual({ text: 'first' })
  },
)
