// Runs for: apps/server/memory, apps/web/src/memory
// Holds: the startup growth check without a server: silent first baselines, growth past each threshold reported once, the startup budget, files that come and go, and the daily gate.
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { expect, test } from 'vitest'
import { readEvents } from '#store/event-log.ts'
import { titanAgentFolder } from '#store/home-migration.ts'
import { withWriter } from '#store/writer.ts'
import { memoryPath } from '#memory/files.ts'
import { startupGrowthCheck } from '#memory/growth.ts'

const START = Date.parse('2026-11-30T09:00:00.000Z')
const HOUR_MS = 3_600_000
const DAY_MS = 24 * HOUR_MS

async function createTitan({ id }: { id: string }) {
  await withWriter({
    titanId: id,
    create: true,
    fn: () => {},
  })
}

function writeBytes({
  path,
  bytes,
}: {
  path: string
  bytes: number
}) {
  mkdirSync(
    dirname(path),
    { recursive: true },
  )
  writeFileSync(
    path,
    'x'.repeat(bytes),
  )
}

const ownMemory = ({ id }: { id: string }) => memoryPath({ file: `titans/${id}.md` })

const reports = ({ id }: { id: string }) => readEvents({
  titanId: id,
  types: ['titan.message'],
}).filter(event => event.actor === 'othrys')
  .map(event => event.type === 'titan.message' ? event.data.text : undefined)

test(
  'growth past each threshold reports once, counted from the retained baseline',
  async () => {
    const id = 'growth-thresholds'
    await createTitan({ id })
    const contract = join(
      titanAgentFolder({ titanId: id }),
      'AGENTS.md',
    )
    writeBytes({
      path: ownMemory({ id }),
      bytes: 300,
    })
    writeBytes({
      path: contract,
      bytes: 1000,
    })
    await startupGrowthCheck({
      titanId: id,
      now: START,
    })
    expect(reports({ id })).toEqual([])

    writeBytes({
      path: ownMemory({ id }),
      bytes: 300 + 747,
    })
    writeBytes({
      path: contract,
      bytes: 1000 + 2047,
    })
    await startupGrowthCheck({
      titanId: id,
      now: START + HOUR_MS,
    })
    expect(reports({ id })).toEqual([])

    writeBytes({
      path: ownMemory({ id }),
      bytes: 300 + 748,
    })
    writeBytes({
      path: contract,
      bytes: 1000 + 2048,
    })
    await startupGrowthCheck({
      titanId: id,
      now: START + 2 * HOUR_MS,
    })
    await startupGrowthCheck({
      titanId: id,
      now: START + 3 * HOUR_MS,
    })
    expect(reports({ id })).toEqual([
      [
        'Startup growth check:',
        '- memory/titans/growth-thresholds.md grew 250 estimated tokens (748 bytes) to 1048 bytes',
        '- titans/growth-thresholds/agent/AGENTS.md grew 2048 bytes to 3048 bytes',
        'Startup memory totals 350 estimated tokens within the 7500 token budget.',
        'Curate memory and instructions with the inscribe skill.',
      ].join('\n'),
    ])
  },
)

test(
  'memory over the startup budget is reported at every evaluation',
  async () => {
    const id = 'growth-budget'
    await createTitan({ id })
    writeBytes({
      path: ownMemory({ id }),
      bytes: 22_500,
    })
    await startupGrowthCheck({
      titanId: id,
      now: START,
    })
    expect(reports({ id })).toEqual([])

    writeBytes({
      path: ownMemory({ id }),
      bytes: 22_501,
    })
    await startupGrowthCheck({
      titanId: id,
      now: START + HOUR_MS,
    })
    await startupGrowthCheck({
      titanId: id,
      now: START + 2 * HOUR_MS,
    })
    const overBudget = [
      'Startup growth check:',
      'Startup memory totals 7501 estimated tokens, over the 7500 token budget.',
      'Curate memory and instructions with the inscribe skill.',
    ].join('\n')
    expect(reports({ id })).toEqual([
      overBudget,
      overBudget,
    ])
  },
)

test(
  'a file that appears is baselined silently, and one that disappears keeps its baseline',
  async () => {
    const id = 'growth-absent'
    await createTitan({ id })
    await startupGrowthCheck({
      titanId: id,
      now: START,
    })
    writeBytes({
      path: ownMemory({ id }),
      bytes: 3000,
    })
    await startupGrowthCheck({
      titanId: id,
      now: START + HOUR_MS,
    })
    expect(reports({ id })).toEqual([])

    rmSync(ownMemory({ id }))
    await startupGrowthCheck({
      titanId: id,
      now: START + 2 * HOUR_MS,
    })
    writeBytes({
      path: ownMemory({ id }),
      bytes: 3750,
    })
    await startupGrowthCheck({
      titanId: id,
      now: START + 3 * HOUR_MS,
    })
    expect(reports({ id })).toEqual([
      [
        'Startup growth check:',
        '- memory/titans/growth-absent.md grew 250 estimated tokens (750 bytes) to 3750 bytes',
        'Startup memory totals 1250 estimated tokens within the 7500 token budget.',
        'Curate memory and instructions with the inscribe skill.',
      ].join('\n'),
    ])
  },
)

test(
  'the daily check skips a second run within a day, and a session start still evaluates',
  async () => {
    const id = 'growth-daily'
    await createTitan({ id })
    writeBytes({
      path: ownMemory({ id }),
      bytes: 22_501,
    })
    const check = ({
      at,
      daily,
    }: {
      at: number
      daily: boolean
    }) => startupGrowthCheck({
      titanId: id,
      now: at,
      daily,
    })

    await check({
      at: START,
      daily: true,
    })
    expect(reports({ id })).toHaveLength(1)
    await check({
      at: START + HOUR_MS,
      daily: true,
    })
    expect(reports({ id })).toHaveLength(1)
    await check({
      at: START + 2 * HOUR_MS,
      daily: false,
    })
    expect(reports({ id })).toHaveLength(2)
    await check({
      at: START + 2 * HOUR_MS + DAY_MS,
      daily: true,
    })
    expect(reports({ id })).toHaveLength(3)
  },
)
