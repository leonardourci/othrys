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
const server = createServer((
  _req,
  res,
) => {
  res.writeHead(
    200,
    { 'content-type': 'application/json' },
  ).end(JSON.stringify({
    phase: 'missing',
    model,
    models: [model],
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

    for (const event of [
      {
        operation: 'voice.model.load.start',
        text: 'PRIVATE_TRANSCRIPT_MUST_NOT_APPEAR',
      },
      {
        operation: 'voice.model.load.end',
        ms: 125,
      },
      {
        operation: 'voice.transcription',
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
        message: 'PRIVATE_ERROR_MUST_NOT_APPEAR',
      },
      {
        operation: 'voice.error',
        action: 'PRIVATE_STAGE_MUST_NOT_APPEAR',
      },
    ]) {
      console.error(JSON.stringify(event))
    }

    console.log(JSON.stringify({ url: `http://127.0.0.1:${server.address().port}` }))
  },
)

const stop = () => {
  server.closeAllConnections()
  server.close(() => process.exit(0))
}

process.stdin.on(
  'end',
  stop,
)
process.stdin.resume()
process.on(
  'SIGTERM',
  stop,
)
