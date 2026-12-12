import { chmodSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { flushLogs, logMode } from '#core/diagnostics.ts'
import { logFiles } from '#diagnostics/log-files.ts'
import { DEFAULT_VOICE } from '#voice/model.ts'
import { beforeAll, expect, onTestFinished, test } from 'vitest'
import { createServer, request } from 'node:http'
import { localToken } from '#core/server-state.ts'
import { editSettings } from './setup/settings-file.ts'
import { startOthrys, until, type Othrys } from './setup/othrys.ts'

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
  'voice requests require the installation token before starting or contacting an engine',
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
  },
)

test(
  'unknown voice routes return 404 for an authenticated caller',
  async () => {
    const response = await fetch(
      `http://127.0.0.1:${server.port()}/api/voice/toString`,
      { headers: { authorization: `Bearer ${localToken()}` } },
    )
    expect(response.status).toBe(404)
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
  'Othrys starts the managed voice program on demand and closes it with the server',
  async () => {
    const fixture = join(
      import.meta.dirname,
      'setup/fixtures/voice-server.mjs',
    )
    const record = join(
      process.env.TMPDIR!,
      'voice-sidecar.pid',
    )
    chmodSync(
      fixture,
      0o755,
    )
    process.env.OTHRYS_VOICE_SERVER = fixture
    process.env.VOICE_FIXTURE_PID = record
    editSettings({
      change: ({ document }) => {
        document.global.voice = DEFAULT_VOICE
      },
    })
    await until({
      what: 'managed voice settings',
      check: () => server.home().settings.settings.voice.serverUrl === '',
    })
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
      const response = await fetch(
        `http://127.0.0.1:${server.port()}/api/voice/status`,
        { headers: { authorization: `Bearer ${localToken()}` } },
      )
      expect(response.status).toBe(200)
      expect(await response.json()).toMatchObject({
        phase: 'missing',
        model: { name: 'Fixture voice server' },
      })

      const status = async () => {
        const response = await fetch(
          `http://127.0.0.1:${server.port()}/api/voice/status`,
          { headers: { authorization: `Bearer ${localToken()}` } },
        )
        expect(response.status).toBe(200)

        return response.json()
      }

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
        expect(await status()).toMatchObject({ phase })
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
      const logged = logFiles().flatMap(file => readFileSync(
        file.path,
        'utf8',
      ).trim()
        .split('\n')
        .filter(Boolean)
        .map(line => JSON.parse(line)))
      expect(logged).toContainEqual(expect.objectContaining({
        operation: 'voice.model.load.end',
        ms: 125,
      }))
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
      expect(logged).toContainEqual(expect.objectContaining({
        operation: 'voice.transcription',
        provider: 'voice-server',
        pid: process.pid,
      }))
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
