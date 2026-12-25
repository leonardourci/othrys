#!/usr/bin/env node
import { createServer } from 'node:http'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const record = join(
  process.env.OTHRYS_HOME,
  'fixture-voice-model.json',
)
const state = existsSync(record) ? JSON.parse(readFileSync(
  record,
  'utf8',
)) : {
  installed: false,
  downloads: 0,
  verifications: 0,
}
const limit = Number(process.argv[process.argv.indexOf('--exit-without-clients') + 1]) * 1000
let clients = 0
let abandoned = setTimeout(
  () => process.exit(0),
  limit,
)

const followers = new Set()
let followed = 0

process.on(
  'SIGUSR2',
  () => followers.forEach(res => res.end()),
)

const follow = ({ res }) => {
  clients++
  followed++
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
  const silent = existsSync(join(
    process.env.OTHRYS_HOME,
    'fixture-voice-silent',
  ))

  if (req.url === '/voice/events' && silent) {
    res.writeHead(404).end()

    return
  }

  if (req.url === '/voice/events') {
    follow({ res })

    return
  }

  if (req.url === '/voice/download') {
    state.verifications++

    if (!state.installed) {
      state.installed = true
      state.downloads++
    }

    writeFileSync(
      record,
      JSON.stringify(state),
    )
  }

  if (req.url === '/voice/model') {
    state.installed = false
    writeFileSync(
      record,
      JSON.stringify(state),
    )
  }

  const model = {
    id: 'cohere-transcribe-2.0',
    name: 'Cohere Transcribe 2 (Q8)',
    filename: 'model.gguf',
    bytes: 2352361856,
    installed: state.installed,
    license: 'Apache-2.0',
  }
  res.setHeader(
    'content-type',
    'application/json',
  )
  res.end(JSON.stringify(req.url === '/v1/audio/transcriptions'
    ? { text: 'Real proxy response' }
    : {
      phase: state.installed ? 'unloaded' : 'missing',
      verificationCalls: state.verifications,
      followed,
      model,
      models: [model],
      downloadedBytes: 0,
      totalBytes: model.bytes,
      capabilities: {
        download: true,
        delete: true,
        warm: true,
      },
    }))
})
server.listen(
  0,
  '127.0.0.1',
  () => console.log(JSON.stringify({ url: `http://127.0.0.1:${server.address().port}` })),
)
