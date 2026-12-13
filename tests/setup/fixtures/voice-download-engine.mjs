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
const server = createServer((
  req,
  res,
) => {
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
process.stdin.on(
  'end',
  () => {
    server.closeAllConnections()
    server.close()
  },
)
process.stdin.resume()
