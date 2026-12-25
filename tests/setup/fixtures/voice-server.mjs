#!/usr/bin/env node
import { createServer } from 'node:http'
import { writeFileSync } from 'node:fs'

const model = {
  id: 'cohere-transcribe-2.0',
  name: 'Fixture voice server',
  filename: 'model.gguf',
  bytes: 2352361856,
  installed: false,
  license: 'Apache-2.0',
}
const EVENTS = [
  {
    operation: 'voice.unknown',
    text: 'PRIVATE_TRANSCRIPT_MUST_NOT_APPEAR',
  },
  {
    operation: 'voice.model.load',
    ms: 125,
  },
  {
    operation: 'voice.transcription',
    at: new Date(Date.now() - 60_000).toISOString(),
    level: 'warn',
    pid: 4242,
    audioSeconds: 10,
    decodeMs: 20,
    inferenceMs: 40,
    audio: 'PRIVATE_AUDIO_MUST_NOT_APPEAR',
  },
  {
    operation: 'voice.model.unload',
    action: 'discard',
  },
  {
    operation: 'voice.error',
    action: 'transcribe',
    level: 'error',
    code: 'IO_NOTFOUND',
    message: 'PRIVATE_ERROR_MUST_NOT_APPEAR',
  },
  {
    operation: 'voice.error',
    action: 'PRIVATE_STAGE_MUST_NOT_APPEAR',
  },
]

if (!process.argv.includes('--no-log-files')) {
  process.exit(1)
}

const limit = Number(process.argv[process.argv.indexOf('--exit-without-clients') + 1]) * 1000
let clients = 0
let abandoned = setTimeout(
  () => process.exit(0),
  limit,
)

const followers = new Set()

process.on(
  'SIGTERM',
  () => {
    followers.forEach(res => res.write(`${JSON.stringify({
      operation: 'voice.server.stop',
      action: 'signal',
      ms: 10,
    })}\n`))
    setTimeout(
      () => process.exit(0),
      100,
    )
  },
)

process.on(
  'SIGUSR2',
  () => followers.forEach(res => res.end()),
)

const follow = ({ res }) => {
  clients++
  followers.add(res)
  clearTimeout(abandoned)
  res.writeHead(200).write('\n')
  res.once(
    'close',
    () => {
      clients--
      followers.delete(res)

      if (!clients) {
        abandoned = setTimeout(
          () => process.exit(0),
          limit,
        )
      }
    },
  )
}

const server = createServer((
  req,
  res,
) => {
  if (req.url === '/voice/events') {
    follow({ res })
    EVENTS.forEach(event => res.write(`${JSON.stringify(event)}\n`))

    return
  }

  const policy = req.headers['x-othrys-idle-unload']
  const phase = policy === 'never' ? 'ready' : policy === 'immediately' ? 'unloaded' : 'missing'
  const selected = {
    ...model,
    installed: phase !== 'missing',
  }
  res.writeHead(
    200,
    { 'content-type': 'application/json' },
  ).end(JSON.stringify({
    phase,
    model: selected,
    models: [selected],
    downloadedBytes: 0,
    totalBytes: model.bytes,
  }))
})
server.listen(
  0,
  '127.0.0.1',
  () => {
    writeFileSync(
      process.env.VOICE_FIXTURE_PID,
      String(process.pid),
    )

    const ready = JSON.stringify({ url: `http://127.0.0.1:${server.address().port}` })
    process.stdout.write(`${ready}\n${'PRIVATE_STDOUT '.repeat(512)}\n`)
  },
)
