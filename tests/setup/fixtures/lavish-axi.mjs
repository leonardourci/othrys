#!/usr/bin/env node
import { appendFileSync, existsSync, readFileSync, unlinkSync, watch } from 'node:fs'
import { dirname, join } from 'node:path'

const [
  action,
  page,
  flag,
  text,
] = process.argv.slice(2)
const folder = dirname(page)
const calls = join(
  folder,
  'lavish-calls.jsonl',
)

if (action === 'reply') {
  appendFileSync(
    calls,
    JSON.stringify({
      action,
      text,
    }) + '\n',
  )
  console.log('reply:\n  status: sent')
} else if (action === 'poll') {
  const delivery = join(
    folder,
    'deliver.toon',
  )

  const consume = () => {
    if (existsSync(delivery)) {
      const body = readFileSync(
        delivery,
        'utf8',
      )
      unlinkSync(delivery)
      watcher.close()
      process.stdout.write(body)
    }
  }

  const watcher = watch(
    folder,
    consume,
  )
  appendFileSync(
    calls,
    JSON.stringify({
      action,
      owner: flag === '--owner' ? text : undefined,
    }) + '\n',
  )
  consume()
} else {
  throw new Error('The fixture accepts only poll and reply')
}
