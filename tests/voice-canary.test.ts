// Runs for: apps/server/cli/version-name.ts, apps/server/cli/version.ts, apps/server/github, apps/server/programs, apps/server/upgrade, apps/server/voice, apps/voice-server, apps/web/src/voice, scripts/voice-server
import { fakeGithubTools } from './setup/github.ts'
import { VOICE_API_VERSION } from '#voice/protocol.ts'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, expect, onTestFinished, test, vi } from 'vitest'
import type { VoiceStatus } from '#voice/model.ts'
import { createVoiceService } from '#voice/service.ts'
import { VOICE_CANARY_MANIFEST, voiceAssetFilename, voiceCanaryArtifactName } from '#voice/asset-source.ts'
import { processStart } from '#store/process-identity.ts'
import { until } from './setup/othrys.ts'
import { removeScratch } from './setup/scratch.ts'

const commit = 'a'.repeat(40)
const fingerprint = 'f'.repeat(64)
const version = {
  label: 'v0.3.1-canary.1',
  commit: 'b'.repeat(40),
  voiceProgram: fingerprint,
}
const directory = join(
  process.env.TMPDIR!,
  'voice-canary',
)
const metadata = join(
  directory,
  'metadata',
)
const binary = join(
  directory,
  'binary',
)
const configFile = join(
  directory,
  'github.json',
)
const callsFile = join(
  directory,
  'calls.jsonl',
)
const target = {
  platform: process.platform,
  architecture: process.arch,
}
const name = voiceCanaryArtifactName({
  fingerprint,
  ...target,
})
const payload = readFileSync(join(
  import.meta.dirname,
  'setup/fixtures/voice-download-engine.mjs',
))
const asset = {
  ...target,
  version: '0.3.0',
  file: voiceAssetFilename({
    version: '0.3.0',
    ...target,
  }),
  bytes: payload.length,
  sha256: createHash('sha256').update(payload)
    .digest('hex'),
}
const programs = join(
  process.env.OTHRYS_HOME!,
  'voice/server',
  `${target.platform}-${target.architecture}`,
)
const modelFile = join(
  process.env.OTHRYS_HOME!,
  'fixture-voice-model.json',
)
let service: ReturnType<typeof createVoiceService> | undefined
const network = fetch
let firstAnswer: Promise<void> | undefined

// eslint-disable-next-line othrys/object-params -- Fetch owns this callback signature.
const localFetch: typeof fetch = async (
  input,
  options,
) => {
  if (new URL(String(input)).hostname !== '127.0.0.1') {
    throw new Error('Unexpected network request in canary fixture')
  }

  const held = firstAnswer
  firstAnswer = undefined
  await held

  return network(
    input,
    options,
  )
}

const configure = ({ changes = {} }: { changes?: Record<string, unknown> } = {}) => writeFileSync(
  configFile,
  JSON.stringify({
    commit,
    calls: callsFile,
    runs: [
      {
        id: 123,
        head_sha: commit,
        head_branch: 'main',
        event: 'push',
        path: '.github/workflows/voice-build.yml',
        conclusion: 'success',
      },
    ],
    artifacts: [
      {
        name,
        expired: false,
      },
      {
        name: `${name}-manifest`,
        expired: false,
      },
    ],
    artifactDirectories: {
      [name]: binary,
      [`${name}-manifest`]: metadata,
    },
    ...changes,
  }),
)

const calls = (): string[][] => readFileSync(
  callsFile,
  'utf8',
).trim()
  .split('\n')
  .filter(Boolean)
  .map(line => JSON.parse(line))
const call = ({
  path = 'status',
  method = 'GET',
}: {
  path?: string
  method?: string
} = {}) => service!.request({
  serverUrl: '',
  path: `/voice/${path}`,
  method,
  signal: AbortSignal.timeout(10_000),
})

beforeEach(() => {
  rmSync(
    directory,
    {
      recursive: true,
      force: true,
    },
  )
  removeScratch({
    path: join(
      process.env.OTHRYS_HOME!,
      'voice',
    ),
  })
  rmSync(
    modelFile,
    { force: true },
  )
  mkdirSync(
    metadata,
    { recursive: true },
  )
  mkdirSync(
    binary,
    { recursive: true },
  )
  writeFileSync(
    join(
      metadata,
      VOICE_CANARY_MANIFEST,
    ),
    JSON.stringify({
      v: 1,
      apiVersion: VOICE_API_VERSION,
      fingerprint,
      commit,
      asset,
    }),
  )
  writeFileSync(
    join(
      binary,
      asset.file,
    ),
    payload,
  )
  writeFileSync(
    callsFile,
    '',
  )
  Object.assign(
    process.env,
    fakeGithubTools({ answers: 'upgrade-gh-answers.mjs' }),
  )
  process.env.OTHRYS_FAKE_UPGRADE_ARTIFACT = configFile
  delete process.env.OTHRYS_VOICE_SERVER
  configure()
  vi.spyOn(
    globalThis,
    'fetch',
  ).mockImplementation(localFetch)
  service = createVoiceService({
    programPaths: [],
    version,
  })
})

afterEach(async () => {
  await service?.close()
  service = undefined
  vi.restoreAllMocks()
})

test(
  'canary consent installs by voice inputs and reuses the verified cache across app commits offline',
  async () => {
    const status = await call()
    expect(status.body).toMatchObject({
      server: {
        installed: false,
        available: true,
        bytes: payload.length,
      },
    })
    expect(calls().filter(args => args[0] === 'run')
      .map(args => args[args.indexOf('--name') + 1])).toEqual([`${name}-manifest`])
    await call({
      path: 'download',
      method: 'POST',
    })
    await until({
      what: 'canary program and model installation',
      check: async () => ((await call()).body as VoiceStatus).model.installed,
    })
    const record = JSON.parse(readFileSync(
      join(
        programs,
        'install.json',
      ),
      'utf8',
    ))
    expect(record).toMatchObject({
      commit,
      fingerprint,
      artifactRun: 123,
      sha256: asset.sha256,
    })
    expect(calls().some(args => args[0] === 'run' && args[args.indexOf('--name') + 1] === name)).toBe(true)
    await service!.close()
    configure({ changes: { error: 'AUTH_REQUIRED' } })
    const before = calls().length
    service = createVoiceService({
      programPaths: [],
      version,
    })
    expect((await call()).body).toMatchObject({
      server: { installed: true },
      model: { installed: true },
    })
    expect(calls().length).toBe(before)
    await service.close()
    service = createVoiceService({
      programPaths: [],
      version: {
        ...version,
        commit: 'c'.repeat(40),
      },
    })
    expect((await call()).body).toMatchObject({
      server: { installed: true },
      model: { installed: true },
    })
    expect(calls().length).toBe(before)
    await service.close()
    service = createVoiceService({
      programPaths: [],
      version: {
        ...version,
        voiceProgram: 'e'.repeat(64),
      },
    })
    await service.updateProgram()
    await until({
      what: 'the lookup of the update',
      check: () => calls().length > before,
    })
    const { server } = (await call()).body as VoiceStatus
    expect(server).toMatchObject({
      installed: true,
      available: true,
    })
    expect(server?.error).toBeUndefined()
    expect(existsSync(join(
      programs,
      asset.sha256,
    ))).toBe(true)
  },
)

const brokenFile = join(
  process.env.OTHRYS_HOME!,
  'fixture-voice-broken',
)

const recordFile = join(
  programs,
  'install.json',
)
const recordedProgram = (): string => JSON.parse(readFileSync(
  recordFile,
  'utf8',
)).sha256

const runningFile = join(
  process.env.OTHRYS_HOME!,
  'voice/server/running.json',
)
const runningPid = (): number => JSON.parse(readFileSync(
  runningFile,
  'utf8',
)).pid

const isAlive = ({ pid }: { pid: number }) => {
  try {
    process.kill(
      pid,
      0,
    )

    return true
  } catch {
    return false
  }
}

const upgradeProgram = async ({
  restarting = false,
  published = true,
}: {
  restarting?: boolean
  published?: boolean
} = {}) => {
  await call({
    path: 'download',
    method: 'POST',
  })
  await until({
    what: 'the first program and model',
    check: async () => ((await call()).body as VoiceStatus).model.installed,
  })
  await service!.close({ restarting })
  const nextFingerprint = 'e'.repeat(64)
  const nextPayload = Buffer.concat([
    payload,
    Buffer.from(`\nif (existsSync(${JSON.stringify(brokenFile)})) process.exit(1)\n`),
  ])
  const nextAsset = {
    ...asset,
    bytes: nextPayload.length,
    sha256: createHash('sha256').update(nextPayload)
      .digest('hex'),
  }
  const nextName = voiceCanaryArtifactName({
    fingerprint: nextFingerprint,
    ...target,
  })
  writeFileSync(
    join(
      metadata,
      VOICE_CANARY_MANIFEST,
    ),
    JSON.stringify({
      v: 1,
      apiVersion: VOICE_API_VERSION,
      fingerprint: nextFingerprint,
      commit,
      asset: nextAsset,
    }),
  )
  writeFileSync(
    join(
      binary,
      asset.file,
    ),
    nextPayload,
  )
  const publish = () => configure({
    changes: {
      artifacts: [
        {
          name: nextName,
          expired: false,
        },
        {
          name: `${nextName}-manifest`,
          expired: false,
        },
      ],
      artifactDirectories: {
        [nextName]: binary,
        [`${nextName}-manifest`]: metadata,
      },
    },
  })

  if (published) {
    publish()
  } else {
    configure({ changes: { artifacts: [] } })
  }

  service = createVoiceService({
    programPaths: [],
    version: {
      ...version,
      voiceProgram: nextFingerprint,
    },
  })

  return {
    next: nextAsset.sha256,
    publish,
  }
}

test(
  'after an upgrade the new voice program installs by itself, without asking for the model again, and older downloads go once it answers',
  async () => {
    const { next } = await upgradeProgram()
    const model = readFileSync(
      modelFile,
      'utf8',
    )
    const interrupted = `${'d'.repeat(64)}.partial`

    for (const file of [
      interrupted,
      'notes.txt',
    ]) {
      writeFileSync(
        join(
          programs,
          file,
        ),
        'not a program',
      )
    }

    const answer = Promise.withResolvers<void>()
    onTestFinished(() => answer.resolve())
    firstAnswer = answer.promise
    await service!.updateProgram()
    await until({
      what: 'the new program on disk',
      check: () => existsSync(join(
        programs,
        next,
      )),
    })
    expect((await call()).body).toMatchObject({
      server: {
        installed: false,
        updating: true,
      },
    })
    expect(readdirSync(programs)).toEqual(expect.arrayContaining([
      asset.sha256,
      interrupted,
    ]))
    answer.resolve()
    const warm = await call({
      path: 'warm',
      method: 'POST',
    })
    expect(warm.body).toMatchObject({
      server: { installed: true },
      model: { installed: true },
    })
    expect(((await call()).body as VoiceStatus).server?.updating).toBeUndefined()
    expect(readdirSync(programs).sort()).toEqual([
      'install.json',
      'notes.txt',
      next,
    ].sort())
    expect(readFileSync(
      modelFile,
      'utf8',
    )).toBe(model)
  },
)

test(
  'an updated voice program that does not start says so, keeps the older one and is tried again at the next voice request',
  async () => {
    const { next } = await upgradeProgram()
    writeFileSync(
      brokenFile,
      '',
    )
    onTestFinished(() => rmSync(
      brokenFile,
      { force: true },
    ))
    await service!.updateProgram()
    await until({
      what: 'the new program to be recorded',
      check: () => recordedProgram() === next,
    })
    const press = async () => ((await call({
      path: 'warm',
      method: 'POST',
    })).body as VoiceStatus).server
    expect(await press()).toMatchObject({
      installed: false,
      available: false,
      error: expect.stringContaining('did not start'),
    })
    expect(readdirSync(programs)).toContain(asset.sha256)
    rmSync(brokenFile)
    const recovered = await press()
    expect(recovered).toMatchObject({ installed: true })
    expect(recovered?.error).toBeUndefined()
    expect(readdirSync(programs)).toContain(next)
    expect(readdirSync(programs)).not.toContain(asset.sha256)
  },
)

test(
  'the voice server left running serves a dictation on the next Othrys, then the updated one replaces it',
  async () => {
    const { next } = await upgradeProgram({ restarting: true })
    const earlier = runningPid()
    service!.dictations.recording({ lease: 'speaking' })
    await service!.resume()
    await until({
      what: 'the new program on disk',
      check: () => existsSync(join(
        programs,
        next,
      )),
    })
    const during = await call({
      path: 'warm',
      method: 'POST',
    })
    expect(during.body).toMatchObject({
      server: {
        installed: true,
        phase: 'ready',
      },
      model: { installed: true },
    })
    const followed = async () => ((await call()).body as { followed: number }).followed
    const before = await followed()
    process.kill(
      earlier,
      'SIGUSR2',
    )
    await until({
      what: 'Othrys to listen to the same voice server again',
      check: async () => await followed() === before + 1,
    })
    expect((await dictate()).text).toBe('Real proxy response')
    expect(runningPid()).toBe(earlier)
    expect(readdirSync(programs)).toContain(asset.sha256)
    service!.dictations.recorded({
      lease: 'speaking',
      discarded: true,
    })
    await until({
      what: 'the updated voice server to take over',
      check: () => !readdirSync(programs).includes(asset.sha256),
    })
    expect((await call()).body).toMatchObject({ server: { installed: true } })
    expect(runningPid()).not.toBe(earlier)
    expect(isAlive({ pid: earlier })).toBe(false)
    expect(readdirSync(programs)).not.toContain(asset.sha256)
  },
)

const dictate = async () => {
  const warm = await call({
    path: 'warm',
    method: 'POST',
  })
  const { body } = await service!.request({
    serverUrl: '',
    path: '/v1/audio/transcriptions',
    method: 'POST',
    body: new FormData(),
    signal: AbortSignal.timeout(10_000),
  })

  return {
    server: (warm.body as VoiceStatus).server,
    text: (body as { text?: string }).text,
  }
}

const laterThanTheNextTry = () => vi.spyOn(
  Date,
  'now',
).mockReturnValue(Date.parse('2100-01-01T00:00:00Z'))

test(
  'after an upgrade whose voice program does not exist yet, dictation goes on with the one there is until the new one appears',
  async () => {
    const {
      next,
      publish,
    } = await upgradeProgram({ published: false })
    await service!.resume()
    const before = await dictate()
    expect(before).toMatchObject({
      server: {
        installed: true,
        available: true,
        phase: 'ready',
      },
      text: 'Real proxy response',
    })
    expect(before.server?.error).toBeUndefined()
    expect(before.server?.updating).toBeUndefined()
    const earlier = runningPid()
    publish()
    laterThanTheNextTry()
    expect((await dictate()).text).toBe('Real proxy response')
    await until({
      what: 'the new program to take over',
      check: () => !readdirSync(programs).includes(asset.sha256),
    })
    const after = await dictate()
    expect(after).toMatchObject({
      server: { installed: true },
      text: 'Real proxy response',
    })
    expect(runningPid()).not.toBe(earlier)
    expect(isAlive({ pid: earlier })).toBe(false)
    expect(readdirSync(programs)).toEqual(expect.arrayContaining([next]))
    expect(readdirSync(programs)).not.toContain(asset.sha256)
  },
)

const silentFile = join(
  process.env.OTHRYS_HOME!,
  'fixture-voice-silent',
)
test.each([
  {
    program: 'with another API version',
    change: () => writeFileSync(
      recordFile,
      JSON.stringify({
        ...JSON.parse(readFileSync(
          recordFile,
          'utf8',
        )),
        apiVersion: VOICE_API_VERSION + 1,
      }),
    ),
  },
  {
    program: 'that cannot tell Othrys what it does',
    change: () => writeFileSync(
      silentFile,
      '',
    ),
  },
])(
  'after an upgrade a voice program $program is not used, and one plain line says that voice is off until the new one is there',
  async ({ change }) => {
    onTestFinished(() => rmSync(
      silentFile,
      { force: true },
    ))
    const { publish } = await upgradeProgram({ published: false })
    change()
    const off = await dictate()
    expect(off).toMatchObject({
      server: {
        installed: false,
        error: 'Voice is off until the program for this version is ready.',
      },
    })
    expect(off.text).toBeUndefined()
    expect(existsSync(runningFile)).toBe(false)
    rmSync(
      silentFile,
      { force: true },
    )
    publish()
    laterThanTheNextTry()
    expect((await dictate()).text).toBe('Real proxy response')
    await until({
      what: 'the new program to take over',
      check: () => !readdirSync(programs).includes(asset.sha256),
    })
  },
)

test(
  'a process that is not the voice server this home started is neither used nor stopped',
  async () => {
    const stranger = spawn(
      process.execPath,
      [
        '--eval',
        'setInterval(() => {}, 1000)',
      ],
      { stdio: 'ignore' },
    )
    onTestFinished(() => {
      stranger.kill()
    })
    const start = await processStart({ pid: stranger.pid! })
    const record = {
      pid: stranger.pid,
      start,
      home: realpathSync(process.env.OTHRYS_HOME!),
      url: 'http://127.0.0.1:9',
      checksum: asset.sha256,
    }

    for (const changes of [
      { start: 'Thu Jan  1 00:00:00 2026' },
      { home: '/another/home' },
      { url: 'http://192.0.2.1:8080' },
    ]) {
      mkdirSync(
        dirname(runningFile),
        { recursive: true },
      )
      writeFileSync(
        runningFile,
        JSON.stringify({
          ...record,
          ...changes,
        }),
      )
      await service!.resume()
      expect((await call()).body).toMatchObject({ server: { installed: false } })
      await service!.close()
      expect(isAlive({ pid: stranger.pid! })).toBe(true)
      service = createVoiceService({
        programPaths: [],
        version,
      })
    }
  },
)

test(
  'a home that never installed a voice program is asked before any download, also after an upgrade',
  async () => {
    await service!.updateProgram()
    expect((await call()).body).toMatchObject({
      server: {
        installed: false,
        available: true,
      },
    })
    expect(((await call()).body as VoiceStatus).server?.updating).toBeUndefined()
    expect(calls().filter(args => args[0] === 'run')
      .map(args => args[args.indexOf('--name') + 1])).toEqual([`${name}-manifest`])
  },
)

test.each([
  {
    changes: { artifacts: [] },
    reason: 'Voice is off until the program for this version is ready.',
  },
  {
    changes: {
      artifacts: [
        {
          name: `${name}-manifest`,
          expired: false,
        },
      ],
    },
    reason: 'Voice is off until the program for this version is ready.',
  },
  {
    changes: {
      error: 'AUTH_REQUIRED',
      message: 'PRIVATE_GITHUB_ERROR',
    },
    reason: 'GitHub login is unavailable',
  },
  {
    changes: {
      runs: [
        {
          id: 123,
          head_sha: commit,
          head_branch: 'main',
          event: 'push',
          path: '.github/workflows/build.yml',
          conclusion: 'success',
        },
      ],
    },
    reason: 'Voice is off until the program for this version is ready.',
  },
])(
  'an unavailable canary program reports a plain reason without downloading or compiling ($reason)',
  async ({
    changes,
    reason,
  }) => {
    configure({ changes })
    const status = await call()
    expect(status.body).toMatchObject({
      server: {
        installed: false,
        available: false,
        error: expect.stringContaining(reason),
      },
    })
    expect(JSON.stringify(status.body)).not.toContain('PRIVATE_GITHUB_ERROR')
    expect(calls().some(args => args[0] === 'run')).toBe(false)
    expect(existsSync(modelFile)).toBe(false)
  },
)

test(
  'a canary program with the wrong checksum is never executed',
  async () => {
    writeFileSync(
      join(
        binary,
        asset.file,
      ),
      Buffer.alloc(
        payload.length,
        'x',
      ),
    )
    await call()
    await call({
      path: 'download',
      method: 'POST',
    })
    await until({
      what: 'canary integrity error',
      check: async () => ((await call()).body as VoiceStatus).server?.phase === 'error',
    })
    expect(((await call()).body as VoiceStatus).server?.installed).toBe(false)
    expect(existsSync(modelFile)).toBe(false)
  },
)

test.each([
  { fingerprint: 'b'.repeat(64) },
  { apiVersion: 999 },
  { commit: 'd'.repeat(40) },
])(
  'rejects a canary manifest for other voice inputs or API ($fingerprint, $apiVersion)',
  async ({ ...changes }) => {
    writeFileSync(
      join(
        metadata,
        VOICE_CANARY_MANIFEST,
      ),
      JSON.stringify({
        v: 1,
        apiVersion: VOICE_API_VERSION,
        fingerprint,
        commit,
        asset,
        ...changes,
      }),
    )
    expect((await call()).body).toMatchObject({
      server: {
        installed: false,
        available: false,
      },
    })
    expect(calls().filter(args => args[0] === 'run')
      .map(args => args[args.indexOf('--name') + 1])).toEqual([`${name}-manifest`])
  },
)

test(
  'canary downloads keep the manifest and program on the same verified run',
  async () => {
    const other = join(
      directory,
      'other-run',
    )
    mkdirSync(other)
    writeFileSync(
      join(
        other,
        asset.file,
      ),
      Buffer.alloc(
        payload.length,
        'x',
      ),
    )
    const run = {
      head_sha: commit,
      head_branch: 'main',
      event: 'push',
      path: '.github/workflows/voice-build.yml',
      conclusion: 'success',
    }
    configure({
      changes: {
        runs: [
          {
            ...run,
            id: 999,
          },
          {
            ...run,
            id: 123,
          },
        ],
        artifactDirectoriesByRun: { '999': { [name]: other } },
      },
    })
    await call()
    await call({
      path: 'download',
      method: 'POST',
    })
    await until({
      what: 'program verification from the manifest run',
      check: async () => {
        const status = (await call()).body as VoiceStatus

        return status.model.installed || status.server?.phase === 'error'
      },
    })
    expect((await call()).body).toMatchObject({
      server: { installed: true },
      model: { installed: true },
    })
    expect(calls().filter(args => args[0] === 'run')
      .map(args => args[2])).toEqual([
      '123',
      '123',
    ])
  },
)
