// Runs for: apps/server/cli/version-name.ts, apps/server/programs, apps/server/voice, apps/voice-server, apps/web/src/voice, scripts/voice-server
import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import { readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { localToken } from '#app/server-state.ts'
import { voiceAssetFilename } from '#voice/asset-source.ts'
import { startOthrys, until, type Othrys } from '../setup/othrys.ts'

const version = '0.3.0'
const file = voiceAssetFilename({
  version,
  platform: process.platform,
  architecture: process.arch,
})
// The downloaded Node shebang fixture requires the POSIX test harness.
const payload = readFileSync(join(
  import.meta.dirname,
  '../setup/fixtures/voice-download-engine.mjs',
))
let corrupt = true
let unavailableMetadata = true
let interrupt = true
let resumedAt = 0
const halfway = Math.floor(payload.length / 2)
let binaryRequests = 0
let root = ''
const release = createServer((
  req,
  res,
) => {
  res.setHeader(
    'content-type',
    'application/json',
  )

  if (req.url === '/manifest') {
    if (unavailableMetadata) {
      res.writeHead(503).end('{}')

      return
    }

    res.end(JSON.stringify({
      v: 1,
      apiVersion: 1,
      version,
      assets: [
        {
          version,
          platform: process.platform,
          architecture: process.arch,
          file,
          bytes: payload.length,
          sha256: createHash('sha256').update(payload)
            .digest('hex'),
        },
      ],
    }))
  } else if (req.url === `/${file}`) {
    binaryRequests++

    if (corrupt) {
      res.end(Buffer.alloc(payload.length))

      return
    }

    if (interrupt) {
      res.writeHead(
        200,
        { 'content-length': payload.length },
      )
      res.write(payload.subarray(
        0,
        halfway,
      ))

      return
    }

    resumedAt = Number(req.headers.range?.match(/bytes=(\d+)-/)?.[1] ?? 0)
    res.writeHead(
      206,
      { 'content-range': `bytes ${resumedAt}-${payload.length - 1}/${payload.length}` },
    )
    res.end(payload.subarray(resumedAt))
  } else {
    res.writeHead(404).end()
  }
})
let server: Othrys
beforeAll(async () => {
  await new Promise<void>(resolve => release.listen(
    0,
    '127.0.0.1',
    resolve,
  ))
  root = `http://127.0.0.1:${(release.address() as { port: number }).port}`
  server = await startOthrys({
    voice: {
      programPaths: [],
      manifestUrl: `${root}/manifest`,
      version: { label: `v${version}` },
    },
  })
})
afterAll(async () => {
  await server.stop()
  await new Promise<void>(resolve => release.close(() => resolve()))
})

const call = async ({
  path = 'status',
  method = 'GET',
}: {
  path?: string
  method?: string
} = {}) => {
  const response = await fetch(
    `http://127.0.0.1:${server.port()}/api/voice/${path}`,
    {
      method,
      headers: { authorization: `Bearer ${localToken()}` },
    },
  )

  return {
    status: response.status,
    body: await response.json(),
  }
}

test(
  'first-use status offers the platform program without downloading, rejects corrupt bytes, retries and installs the model in one operation',
  async () => {
    expect((await call()).body.server).toMatchObject({
      available: false,
      installed: false,
    })
    unavailableMetadata = false
    const missing = await call()
    expect(missing.body).toMatchObject({
      phase: 'missing',
      model: {
        checked: false,
        installed: false,
      },
      server: {
        installed: false,
        available: true,
        bytes: payload.length,
      },
    })
    expect(binaryRequests).toBe(0)
    const warm = await call({
      path: 'warm',
      method: 'POST',
    })
    expect(warm.body).toMatchObject({
      phase: 'missing',
      status: {
        server: { installed: false },
        model: { checked: false },
      },
    })
    await call({
      path: 'download',
      method: 'POST',
    })
    await until({
      what: 'checksum rejection',
      check: async () => {
        const current = await call()

        return current.status !== 200 || current.body.server?.phase === 'error'
      },
    })
    const rejected = await call()
    expect(rejected.status).toBe(200)
    expect(rejected.body.server.installed).toBe(false)
    corrupt = false
    await call({
      path: 'download',
      method: 'POST',
    })
    await until({
      what: 'partial program progress',
      check: async () => (await call()).body.server.downloadedBytes === halfway,
    })
    await server.stop()
    interrupt = false
    await server.start()
    const owner = await server.titan()
    const voice = ({ action }: { action: string }) => owner.owner({
      args: [
        'voice',
        action,
      ],
    })
    expect(await voice({ action: 'status' })).toMatchObject({
      voice: {
        program: { installed: false },
        model: { installed: false },
      },
    })
    expect(binaryRequests).toBe(2)
    await voice({ action: 'install' })
    await until({
      what: 'program and model ready',
      check: async () => (await call()).body.model.installed,
    })
    expect(await voice({ action: 'status' })).toMatchObject({
      voice: {
        program: { installed: true },
        model: { installed: true },
      },
    })
    const installed = await call()
    expect(installed.body).toMatchObject({
      model: {
        checked: true,
        installed: true,
      },
      server: {
        installed: true,
        phase: 'ready',
        downloadedBytes: payload.length,
      },
    })
    expect(binaryRequests).toBe(3)
    expect(resumedAt).toBe(halfway)
    const installRecord = join(
      process.env.OTHRYS_HOME!,
      'voice/server',
      `${process.platform}-${process.arch}`,
      'install.json',
    )
    const savedInstall = readFileSync(
      installRecord,
      'utf8',
    )
    expect(savedInstall).toContain(createHash('sha256').update(payload)
      .digest('hex'))
    writeFileSync(
      installRecord,
      JSON.stringify({
        ...JSON.parse(savedInstall),
        bytes: payload.length + 1,
      }),
    )

    try {
      expect((await call()).body.server.installed).toBe(false)
    } finally {
      writeFileSync(
        installRecord,
        savedInstall,
      )
    }

    await call({
      path: 'model',
      method: 'DELETE',
    })
    expect((await call()).body).toMatchObject({
      model: { installed: false },
      server: { installed: true },
    })
    await call({
      path: 'download',
      method: 'POST',
    })
    await until({
      what: 'model-only reinstall',
      check: async () => (await call()).body.model.installed,
    })
    expect(binaryRequests).toBe(3)
    expect(resumedAt).toBe(halfway)
    await server.stop()
    await server.start()
    await call({
      path: 'download',
      method: 'POST',
    })
    await until({
      what: 'cached model verification',
      check: async () => (await call()).body.verificationCalls === 3,
    })
    expect(JSON.parse(readFileSync(
      join(
        process.env.OTHRYS_HOME!,
        'fixture-voice-model.json',
      ),
      'utf8',
    )).downloads).toBe(2)
    expect(binaryRequests).toBe(3)

    for (const damage of [
      'corrupt',
      'missing',
    ]) {
      if (damage === 'corrupt') {
        await server.stop()
      }

      const record = JSON.parse(readFileSync(
        join(
          process.env.OTHRYS_HOME!,
          'voice/server',
          `${process.platform}-${process.arch}`,
          'install.json',
        ),
        'utf8',
      ))
      const path = join(
        process.env.OTHRYS_HOME!,
        'voice/server',
        `${process.platform}-${process.arch}`,
        record.sha256,
        process.platform === 'win32' ? 'othrys-voice-server.exe' : 'othrys-voice-server',
      )

      if (damage === 'corrupt') {
        writeFileSync(
          path,
          Buffer.alloc(payload.length),
        )
      } else {
        rmSync(path)
      }

      if (damage === 'corrupt') {
        await server.start()
      }

      expect((await call()).body.server.installed).toBe(false)
      await call({
        path: 'download',
        method: 'POST',
      })
      await until({
        what: 'damaged program repair',
        check: async () => (await call()).body.model.installed,
      })
      expect(readFileSync(path)).toEqual(payload)
    }

    expect(binaryRequests).toBe(5)
    await server.stop()
    const unsupported = await startOthrys({
      voice: {
        programPaths: [],
        platform: 'unsupported',
        manifestUrl: `${root}/manifest`,
        version: { label: `v${version}` },
      },
    })

    try {
      const response = await fetch(
        `http://127.0.0.1:${unsupported.port()}/api/voice/status`,
        { headers: { authorization: `Bearer ${localToken()}` } },
      )
      expect(await response.json()).toMatchObject({
        server: {
          available: false,
          installed: false,
        },
        capabilities: { download: false },
      })
      expect(binaryRequests).toBe(5)
      const warm = await fetch(
        `http://127.0.0.1:${unsupported.port()}/api/voice/warm`,
        {
          method: 'POST',
          headers: { authorization: `Bearer ${localToken()}` },
          body: '{}',
        },
      )
      expect(warm.status).toBe(200)
      expect(await warm.json()).toMatchObject({
        phase: 'missing',
        status: {
          server: {
            available: false,
            error: 'A voice server is not available for this platform.',
          },
        },
      })
    } finally {
      await unsupported.stop()
    }
  },
)
