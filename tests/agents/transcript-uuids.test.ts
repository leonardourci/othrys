// Runs for: apps/server/accounts, apps/server/agents, apps/server/messages, apps/server/workers
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, onTestFinished, test } from 'vitest'
import { recordedUuids } from '#agents/transcript-read.ts'

const CHUNK_BYTES = 1024 * 1024

function transcriptPath() {
  const folder = mkdtempSync(join(
    tmpdir(),
    'uuids-',
  ))
  onTestFinished(() => rmSync(
    folder,
    { recursive: true },
  ))

  return join(
    folder,
    'session.jsonl',
  )
}

test(
  'a missing transcript lists no uuids, and one larger than a read chunk lists every uuid, including one cut by a chunk edge',
  async () => {
    const path = transcriptPath()
    expect(await recordedUuids({ path })).toEqual(new Set())
    const first = '11111111-1111-4111-8111-111111111111'
    const cut = '22222222-2222-4222-8222-222222222222'
    const last = '33ABCDEF-3333-4333-8333-333333333333'
    const parent = '44444444-4444-4444-8444-444444444444'
    const head = `{"type":"user","uuid":"${first}"}\n`
    const middle = `{"type":"user","uuid":"${cut}"}\n`
    const tail = `{"type":"user","parentUuid":"${parent}","uuid":"${last}"}\n`
    const nested = '{"message":{"uuid":"nested"}}\n'
    const unfinished = '{"uuid":"unterminated"}'
    const splitInsideKey = middle.indexOf('id"')
    const padding = ' '.repeat(CHUNK_BYTES - head.length - splitInsideKey)

    writeFileSync(
      path,
      `${head}${padding}${middle}${nested}null\n{invalid}\n${tail}${unfinished}`,
    )

    const uuids = await recordedUuids({ path })

    expect([...uuids].toSorted()).toEqual([
      first,
      cut,
      last,
    ])
  },
)
