import { appendFileSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeAll, expect, test } from 'vitest'
import { startOthrys, type Othrys } from './setup/othrys.ts'

let othrys: Othrys
beforeAll(async () => {
  othrys = await startOthrys()
})

test(
  'owner-memory revisions cannot cross a home-polis change',
  async () => {
    const titan = await othrys.titan()

    await titan.owner({
      args: [
        'titan',
        'set',
        '--polis',
        'revision-first',
      ],
    })

    const first = await titan.owner({
      args: [
        'owner',
        'memory',
        'set',
        '--key',
        'preferences',
        '--text',
        'revision-first',
      ],
    })
    await titan.owner({
      args: [
        'titan',
        'set',
        '--polis',
        'revision-next',
      ],
    })
    await titan.owner({
      args: [
        'owner',
        'memory',
        'set',
        '--key',
        'preferences',
        '--text',
        'revision-next',
      ],
    })

    expect((await titan.ownerRefused({
      args: [
        'owner',
        'memory',
        'set',
        '--key',
        'preferences',
        '--text',
        'stale replacement',
        '--if-revision',
        String(first.revision),
      ],
    })).code).toBe('REVISION_CONFLICT')
    expect((await titan.ownerRefused({
      args: [
        'owner',
        'memory',
        'move',
        '--key',
        'preferences',
        '--to',
        'revision-next',
        '--if-revision',
        String(first.revision),
      ],
    })).code).toBe('REVISION_CONFLICT')
    const current = await titan.owner({
      args: [
        'owner',
        'memory',
        'list',
      ],
    })
    expect(current.writable.preferences.text).toBe('revision-next')
    await titan.owner({
      args: [
        'owner',
        'memory',
        'set',
        '--key',
        'preferences',
        '--text',
        'fresh replacement',
        '--if-revision',
        String(current.revision),
      ],
    })
    expect((await titan.owner({
      args: [
        'owner',
        'memory',
        'list',
      ],
    })).writable.preferences.text).toBe('fresh replacement')
    await titan.owner({
      args: [
        'titan',
        'set',
        '--polis',
        'revision-final',
      ],
    })
    await titan.owner({
      args: [
        'owner',
        'memory',
        'set',
        '--key',
        'preferences',
        '--text',
        'revision-final',
      ],
    })
    await titan.owner({
      args: [
        'titan',
        'set',
        '--polis',
        'revision-next',
      ],
    })
    const path = join(
      process.env.OTHRYS_HOME!,
      'owner',
      'poleis',
      'revision-next',
      'memory.jsonl',
    )
    const beforeCorruption = readFileSync(path)
    const firstPath = join(
      process.env.OTHRYS_HOME!,
      'owner',
      'poleis',
      'revision-first',
      'memory.jsonl',
    )
    const beforeFirst = readFileSync(firstPath)

    try {
      const corruptMoves = readFileSync(
        new URL(
          './setup/fixtures/memory/corrupt-owner-moves.jsonl',
          import.meta.url,
        ),
        'utf8',
      ).trimEnd()
        .split('\n')

      for (const invalidEntry of corruptMoves.slice(
        0,
        3,
      )) {
        appendFileSync(
          path,
          `${invalidEntry}\n`,
        )
        const memory = await titan.owner({
          args: [
            'owner',
            'memory',
            'list',
          ],
        })
        expect(memory.writable.preferences.text).toBe('fresh replacement')
        expect(JSON.stringify(memory.memory)).not.toMatch(/Invalid (local sequence|imported sequence|source rewrite|destination rewrite)/)
        expect((await titan.ownerRefused({
          args: [
            'owner',
            'memory',
            'set',
            '--key',
            'preferences',
            '--text',
            'Overwrite corrupt log',
          ],
        })).code).toBe('LOG_CORRUPT')
        writeFileSync(
          path,
          beforeCorruption,
        )
      }

      appendFileSync(
        path,
        `${corruptMoves.slice(3).join('\n')}\n`,
      )
      appendFileSync(
        firstPath,
        readFileSync(new URL(
          './setup/fixtures/memory/owner-move-dependent.jsonl',
          import.meta.url,
        )),
      )
      expect((await titan.owner({
        args: [
          'owner',
          'memory',
          'list',
        ],
      })).writable.preferences.text).toBe('fresh replacement')
      const combined = await titan.owner({
        args: [
          'owner',
          'memory',
          'list',
        ],
      })
      expect(JSON.stringify(combined.memory)).not.toContain('conflicting replacement')
      expect(JSON.stringify(combined.memory)).not.toContain('Rejected source-position import')
      expect(JSON.stringify(combined.memory)).not.toContain('Rejected dependent-source import')
      expect(JSON.stringify(combined.memory)).toContain('revision-final')
      expect(JSON.stringify(combined.memory)).toContain('revision-first')
      expect((await titan.ownerRefused({
        args: [
          'owner',
          'memory',
          'set',
          '--key',
          'preferences',
          '--text',
          'Overwrite corrupt log',
        ],
      })).code).toBe('LOG_CORRUPT')
      writeFileSync(
        path,
        beforeCorruption,
      )
      writeFileSync(
        firstPath,
        beforeFirst,
      )
      appendFileSync(
        path,
        '{"seq":3,"key":"preferences","after":42}\n',
      )
      appendFileSync(
        path,
        readFileSync(
          new URL(
            './setup/fixtures/memory/owner-move-valid-source.jsonl',
            import.meta.url,
          ),
          'utf8',
        ).replace(
          '"seq":3,',
          '"seq":4,',
        ),
      )
      const invalidTail = await titan.owner({
        args: [
          'owner',
          'memory',
          'list',
        ],
      })
      expect(invalidTail.writable.preferences?.text).toBe('fresh replacement')
      expect(JSON.stringify(invalidTail.memory)).not.toContain('Rejected destination-conflict import')
      writeFileSync(
        path,
        beforeCorruption,
      )
      appendFileSync(
        path,
        '{"seq":3,"key":"learnings","after":null,"projectMove":{"project":42}}\n',
      )
      appendFileSync(
        path,
        readFileSync(
          new URL(
            './setup/fixtures/memory/owner-move-valid-source.jsonl',
            import.meta.url,
          ),
          'utf8',
        ).replace(
          '"seq":3,',
          '"seq":4,',
        ),
      )
      const malformedProjectMove = await titan.owner({
        args: [
          'owner',
          'memory',
          'list',
        ],
      })
      expect(malformedProjectMove.writable.preferences?.text).toBe('fresh replacement')
      expect(JSON.stringify(malformedProjectMove.memory)).not.toContain('Rejected destination-conflict import')
      writeFileSync(
        path,
        beforeCorruption,
      )
      appendFileSync(
        path,
        readFileSync(new URL(
          './setup/fixtures/memory/owner-move-gap.jsonl',
          import.meta.url,
        )),
      )
      const gap = await titan.owner({
        args: [
          'owner',
          'memory',
          'list',
        ],
      })
      expect(gap.writable.preferences.text).toBe('fresh replacement')
      expect(JSON.stringify(gap.memory)).not.toContain('Rejected source-gap import')
      expect(JSON.stringify(gap.memory)).toContain('revision-first')
      expect((await titan.ownerRefused({
        args: [
          'owner',
          'memory',
          'set',
          '--key',
          'preferences',
          '--text',
          'Overwrite gapped log',
        ],
      })).code).toBe('LOG_CORRUPT')
      await titan.owner({
        args: [
          'titan',
          'set',
          '--polis',
          'revision-first',
        ],
      })
      expect((await titan.ownerRefused({
        args: [
          'owner',
          'memory',
          'set',
          '--key',
          'preferences',
          '--text',
          'Reuse rejected destination position',
        ],
      })).code).toBe('LOG_CORRUPT')
      writeFileSync(
        path,
        beforeCorruption,
      )
      writeFileSync(
        firstPath,
        beforeFirst,
      )
      appendFileSync(
        path,
        readFileSync(new URL(
          './setup/fixtures/memory/owner-move-valid-source.jsonl',
          import.meta.url,
        )),
      )
      appendFileSync(
        firstPath,
        readFileSync(new URL(
          './setup/fixtures/memory/owner-move-destination-conflict.jsonl',
          import.meta.url,
        )),
      )
      await titan.owner({
        args: [
          'titan',
          'set',
          '--polis',
          'revision-next',
        ],
      })
      const rejectedDestination = await titan.owner({
        args: [
          'owner',
          'memory',
          'list',
        ],
      })
      expect(rejectedDestination.writable.preferences?.text).toBe('fresh replacement')
      expect(JSON.stringify(rejectedDestination.memory)).toContain('revision-first')
      expect(JSON.stringify(rejectedDestination.memory)).not.toContain('Rejected destination-conflict import')
      expect(JSON.stringify(rejectedDestination.memory)).not.toContain('Conflicting destination replacement')
      expect((await titan.ownerRefused({
        args: [
          'owner',
          'memory',
          'set',
          '--key',
          'preferences',
          '--text',
          'Overwrite rejected source move',
        ],
      })).code).toBe('LOG_CORRUPT')
      writeFileSync(
        path,
        beforeCorruption,
      )
      writeFileSync(
        firstPath,
        beforeFirst,
      )
      appendFileSync(
        path,
        [
          '{"v":1,"seq":4,"at":"2026-01-01T00:00:00Z","actor":"web","key":"preferences","before":"Earlier logical entry","after":"Out-of-order replacement"}',
          '{"v":1,"seq":3,"at":"2026-01-01T00:00:00Z","actor":"web","key":"preferences","before":"fresh replacement","after":"Earlier logical entry"}',
          '',
        ].join('\n'),
      )
      const outOfOrder = await titan.owner({
        args: [
          'owner',
          'memory',
          'list',
        ],
      })
      expect(outOfOrder.writable.preferences.text).toBe('fresh replacement')
      expect((await titan.ownerRefused({
        args: [
          'owner',
          'memory',
          'set',
          '--key',
          'preferences',
          '--text',
          'Overwrite out-of-order log',
        ],
      })).code).toBe('LOG_CORRUPT')
    } finally {
      writeFileSync(
        path,
        beforeCorruption,
      )
      writeFileSync(
        firstPath,
        beforeFirst,
      )
    }
  },
)

test(
  'completed project confirmation retries keep their pinned revision',
  async () => {
    const titan = await othrys.titan()
    const path = titan.folder({ name: 'confirmation-retry' })
    await titan.owner({
      args: [
        'project',
        'add',
        path,
      ],
    })
    const saved = await titan.owner({
      args: [
        'project',
        'memory',
        'set',
        '--project',
        path,
        '--key',
        'learnings',
        '--text',
        'Retry this learning',
        '--reason',
        'test',
      ],
    })
    const args = [
      'project',
      'memory',
      'confirm',
      '--project',
      path,
      '--text',
      'Retry this learning',
      '--reason',
      'Evidence',
      '--event-id',
      'confirmation-retry',
      '--if-revision',
      String(saved.revision),
    ]
    const first = await titan.owner({ args })
    const retry = await titan.owner({ args })
    expect(retry.skipped).toBe('duplicate')
    expect(retry.revision).toBe(first.revision)
    expect((await titan.ownerRefused({
      args: [
        ...args.slice(
          0,
          -4,
        ),
        '--event-id',
        'new-confirmation',
        '--if-revision',
        String(saved.revision),
      ],
    })).code).toBe('REVISION_CONFLICT')
  },
)
