import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { recordedUuids } from '#workers/transcript-read.ts'

const CHUNK_BYTES = 1024 * 1024

const record = ({
  uuid,
  parent,
}: {
  uuid: string
  parent?: string
}) => `${JSON.stringify({
  type: 'user',
  ...(parent ? { parentUuid: parent } : {}),
  uuid,
})}\n`

test(
  'a transcript larger than one read chunk lists every recorded uuid, including one cut by a chunk edge',
  async () => {
    const folder = mkdtempSync(join(
      tmpdir(),
      'uuids-',
    ))
    const path = join(
      folder,
      'session.jsonl',
    )
    const first = '11111111-1111-4111-8111-111111111111'
    const cut = '22222222-2222-4222-8222-222222222222'
    const last = '33333333-3333-4333-8333-333333333333'
    const parent = '44444444-4444-4444-8444-444444444444'
    const head = record({ uuid: first })
    const marker = '"uuid":"'
    // The edge falls inside the marker, so only a carried tail can see the whole field.
    const padding = 'x'.repeat(CHUNK_BYTES - head.length - '{"a":"'.length - 4)
    writeFileSync(
      path,
      `${head}{"a":"${padding}"}\n${marker}${cut}"\n${record({
        uuid: last,
        parent,
      })}`,
    )

    const uuids = await recordedUuids({ path })

    expect([...uuids].toSorted()).toEqual([
      first,
      cut,
      last,
    ])
  },
)

test(
  'a transcript that does not exist records no uuids',
  async () => {
    expect(await recordedUuids({
      path: join(
        tmpdir(),
        'no-such-transcript.jsonl',
      ),
    })).toEqual(new Set())
  },
)
