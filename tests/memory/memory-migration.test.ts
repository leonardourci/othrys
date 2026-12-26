// Runs for: apps/server/memory, apps/server/preferences, apps/web/src/memory
// Holds: `pnpm migrate-memory-files` folding the old owner, polis, project and Titan memory logs into Markdown files, and leaving existing files alone.
import { memoryFilePath } from '../setup/memory-path.ts'
import { execFileSync } from 'node:child_process'
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { expect, test } from 'vitest'
import { git } from '../setup/upgrade.ts'

const SHOP_ID = '14dfd34d5aa80ee81aae4329095eb71e3bc5ed6179ebd68066fe5f439b81341d'
const UNKNOWN_ID = 'ffff000000000000000000000000000000000000000000000000000000000000'
const SCRIPT = join(
  import.meta.dirname,
  '..',
  '..',
  'scripts',
  'migrations',
  'memory-files.ts',
)

function writeLines({
  path,
  lines,
}: {
  path: string
  lines: object[]
}) {
  mkdirSync(
    dirname(path),
    { recursive: true },
  )
  writeFileSync(
    path,
    lines.map(line => `${JSON.stringify(line)}\n`).join(''),
  )
}

const owner = ({
  seq,
  at,
  key,
  after,
  ...rest
}: {
  seq: number
  at: string
  key: string
  after: string | null
  [field: string]: unknown
}) => ({
  v: 1,
  seq,
  at: `${at}T10:00:00.000Z`,
  actor: 'titan',
  key,
  before: null,
  after,
  ...rest,
})

const project = ({
  seq,
  at,
  key,
  after,
  ...rest
}: {
  seq: number
  at: string
  key: string
  after: string | null
  [field: string]: unknown
}) => ({
  ...owner({
    seq,
    at,
    key,
    after,
  }),
  id: `event-${seq}`,
  titan: 'default',
  identity: 'remote:github.com/acme/shop',
  ...rest,
})

const titanFact = ({
  n,
  type,
  data,
}: {
  n: number
  type: string
  data: object
}) => ({
  n,
  at: `2026-11-0${n}T10:00:00.000Z`,
  by: 'titan',
  t: 'fact',
  id: `evt_${n}`,
  event: {
    v: 1,
    actor: 'titan',
    cardId: '$all',
    type,
    data,
  },
})

const migrate = ({ home }: { home: string }) => execFileSync(
  process.execPath,
  [
    '--conditions=source',
    SCRIPT,
  ],
  {
    env: {
      ...process.env,
      OTHRYS_HOME: home,
    },
    encoding: 'utf8',
  },
)

test(
  'the memory migration folds the old owner, project and Titan logs into Markdown files once',
  () => {
    const home = mkdtempSync(join(
      process.env.TMPDIR!,
      'memory-migration-',
    ))
    const shop = join(
      home,
      'shop',
    )
    mkdirSync(shop)
    git({
      cwd: shop,
      args: [
        'init',
        '-q',
      ],
    })
    git({
      cwd: shop,
      args: [
        'remote',
        'add',
        'origin',
        'https://github.com/acme/shop.git',
      ],
    })

    writeLines({
      path: join(
        home,
        'owner',
        'memory.jsonl',
      ),
      lines: [
        owner({
          seq: 1,
          at: '2026-11-01',
          key: 'preferences',
          after: 'Talking\n- Answer plainly\n- Give times in UTC',
        }),
        owner({
          seq: 2,
          at: '2026-11-01',
          key: 'learnings',
          after: 'CI needs approval\nThe build runs twice',
        }),
        owner({
          seq: 3,
          at: '2026-11-10',
          key: 'learnings',
          after: 'CI needs approval\nThe build runs twice',
          confirmed: 'CI needs approval',
        }),
        owner({
          seq: 4,
          at: '2026-11-10',
          key: 'scratch',
          after: 'A note to drop',
        }),
        owner({
          seq: 5,
          at: '2026-11-11',
          key: 'scratch',
          after: null,
        }),
        owner({
          seq: 6,
          at: '2026-11-12',
          key: 'learnings',
          after: 'CI needs approval\nThe build runs twice\nDeploys are frozen',
          learning: {
            kind: 'for-now',
            until: 'date:2026-12-31',
          },
        }),
        owner({
          seq: 7,
          at: '2026-11-12',
          key: 'workers',
          after: 'Run lint first',
        }),
        owner({
          seq: 8,
          at: '2026-11-13',
          key: 'workers',
          after: null,
          polisMove: {
            polis: 'work',
            entry: owner({
              seq: 2,
              at: '2026-11-13',
              key: 'workers',
              after: 'Use the work account\nRun lint first',
            }),
          },
        }),
        owner({
          seq: 9,
          at: '2026-11-15',
          key: 'learnings',
          after: 'CI needs approval\nDeploys are frozen',
          projectMove: {
            project: SHOP_ID,
            event: project({
              seq: 2,
              at: '2026-11-15',
              key: 'learnings',
              after: 'Shop builds with pnpm\nThe build runs twice',
              importedLearning: {
                text: 'The build runs twice',
                at: '2026-11-01T10:00:00.000Z',
              },
            }),
          },
        }),
      ],
    })
    writeLines({
      path: join(
        home,
        'owner',
        'poleis',
        'work',
        'memory.jsonl',
      ),
      lines: [
        owner({
          seq: 1,
          at: '2026-11-02',
          key: 'workers',
          after: 'Use the work account',
        }),
        owner({
          seq: 3,
          at: '2026-11-14',
          key: 'preferences',
          after: 'Work only on Acme',
        }),
      ],
    })
    writeLines({
      path: join(
        home,
        'projects',
        SHOP_ID,
        'events.jsonl',
      ),
      lines: [
        project({
          seq: 1,
          at: '2026-11-05',
          key: 'learnings',
          after: 'Shop builds with pnpm',
        }),
        project({
          seq: 3,
          at: '2026-11-16',
          key: 'profile',
          after: 'A web shop',
        }),
        project({
          seq: 4,
          at: '2026-11-16',
          key: 'workers',
          after: 'Check the cart page',
        }),
      ],
    })
    writeLines({
      path: join(
        home,
        'projects',
        UNKNOWN_ID,
        'events.jsonl',
      ),
      lines: [
        project({
          seq: 1,
          at: '2026-11-05',
          key: 'workers',
          after: 'An old project note',
        }),
      ],
    })
    writeLines({
      path: join(
        home,
        'titans',
        'default',
        'titan.log',
      ),
      lines: [
        titanFact({
          n: 1,
          type: 'titan.configured',
          data: { name: 'Poseidon' },
        }),
        titanFact({
          n: 2,
          type: 'titan.project',
          data: {
            before: null,
            after: {
              path: shop,
              name: 'shop',
              detached: false,
            },
          },
        }),
        titanFact({
          n: 3,
          type: 'titan.memory',
          data: {
            key: 'scope',
            before: null,
            after: 'Personal projects',
          },
        }),
        titanFact({
          n: 4,
          type: 'titan.memory',
          data: {
            key: 'left-off',
            before: null,
            after: 'Task 12',
          },
        }),
        titanFact({
          n: 5,
          type: 'titan.memory',
          data: {
            key: 'open-work',
            before: null,
            after: 'Call Ana',
          },
        }),
        titanFact({
          n: 6,
          type: 'titan.memory',
          data: {
            key: 'open-work',
            before: 'Call Ana',
            after: null,
          },
        }),
        titanFact({
          n: 7,
          type: 'titan.memory',
          data: {
            key: 'scope',
            before: 'Personal projects',
            after: 'Personal projects\nNever work repos',
          },
        }),
        titanFact({
          n: 8,
          type: 'titan.memory',
          data: {
            key: 'constructor',
            before: null,
            after: 'A custom memory key',
          },
        }),
      ],
    })

    writeLines({
      path: join(
        home,
        'titans',
        'second',
        'titan.log',
      ),
      lines: [
        titanFact({
          n: 1,
          type: 'titan.project',
          data: {
            after: {
              path: shop,
              name: 'storefront',
              detached: false,
            },
          },
        }),
      ],
    })

    const titanLog = join(
      home,
      'titans',
      'default',
      'titan.log',
    )
    const completeTitanLog = readFileSync(
      titanLog,
      'utf8',
    )
    writeFileSync(
      titanLog,
      completeTitanLog.trimEnd(),
    )
    expect(() => migrate({ home })).toThrow(/Incomplete memory entry in .*titan\.log/)
    writeFileSync(
      titanLog,
      completeTitanLog,
    )

    const output = migrate({ home })

    const memory = ({ file }: { file: string }) => readFileSync(
      memoryFilePath({
        home,
        file,
      }),
      'utf8',
    )

    const expected = {
      'owner.md': [
        '# Owner',
        '<!-- memory tiers: see the inscribe skill -->',
        '',
        '## Preferences',
        '### Talking',
        '- Answer plainly',
        '- Give times in UTC',
        '',
        '## Know-how',
        '- CI needs approval <!--a:2026-11-10-->',
        '- Deploys are frozen (for now, until date:2026-12-31) <!--p:2026-11-12-->',
        '',
      ],
      'poleis/work.md': [
        '# Polis work',
        '<!-- memory tiers: see the inscribe skill -->',
        '',
        '## Preferences',
        '- Work only on Acme',
        '',
        '## Workers',
        '- Use the work account',
        '- Run lint first',
        '',
      ],
      'projects/shop.md': [
        '# Project shop',
        '<!-- memory tiers: see the inscribe skill -->',
        '',
        '## Profile',
        '- A web shop',
        '',
        '## Know-how',
        '- Shop builds with pnpm <!--a:2026-11-05-->',
        '- The build runs twice <!--a:2026-11-01-->',
        '',
        '## Workers',
        '- Check the cart page',
        '',
      ],
      [`projects/${UNKNOWN_ID}.md`]: [
        `# Project ${UNKNOWN_ID}`,
        '<!-- memory tiers: see the inscribe skill -->',
        '',
        '## Workers',
        '- An old project note',
        '',
      ],
      'titans/default.md': [
        '# Titan Poseidon',
        '<!-- memory tiers: see the inscribe skill -->',
        '',
        '## Scope',
        '- Personal projects',
        '- Never work repos',
        '',
        '## Constructor',
        '- A custom memory key',
        '',
      ],
    }

    for (const [
      file,
      lines,
    ] of Object.entries(expected)) {
      expect(memory({ file })).toBe(lines.join('\n'))
    }

    expect(output).toContain(`Project ${UNKNOWN_ID} matches no attached project`)
    expect(memory({ file: 'projects/storefront.md' })).toContain('- Check the cart page')
    expect(readFileSync(
      join(
        home,
        'owner',
        'memory.jsonl',
      ),
      'utf8',
    )).toContain('"seq":9')

    writeFileSync(
      join(
        home,
        'memory',
        'owner.md',
      ),
      '# Owner\n\n## Preferences\n- Edited by hand\n',
    )
    const again = migrate({ home })

    expect(again).toContain('owner.md: already exists, skipped')
    expect(memory({ file: 'owner.md' })).toBe('# Owner\n\n## Preferences\n- Edited by hand\n')
    expect(memory({ file: 'titans/default.md' })).toBe(expected['titans/default.md'].join('\n'))

    const ownerLog = join(
      home,
      'owner',
      'memory.jsonl',
    )
    const savedLog = readFileSync(
      ownerLog,
      'utf8',
    )
    const invalidMove = owner({
      seq: 10,
      at: '2026-11-16',
      key: 'preferences',
      after: null,
      polisMove: {
        polis: 'work',
        entry: owner({
          seq: 4,
          at: '2026-11-16',
          key: 'workers',
          after: 'Unexpected replacement',
        }),
      },
    })
    appendFileSync(
      ownerLog,
      `${JSON.stringify(invalidMove)}\n`,
    )
    expect(() => migrate({ home })).toThrow(/Invalid polis move/)

    writeFileSync(
      ownerLog,
      `${savedLog}${JSON.stringify(owner({
        seq: 10,
        at: '2026-11-16',
        key: 'preferences',
        after: 'Unterminated entry',
      }))}`,
    )
    expect(() => migrate({ home })).toThrow(/Incomplete memory entry/)
    writeFileSync(
      ownerLog,
      savedLog,
    )

    appendFileSync(
      ownerLog,
      `${JSON.stringify(owner({
        seq: 11,
        at: '2026-11-16',
        key: 'preferences',
        after: 'An entry after a gap',
      }))}\n`,
    )
    expect(() => migrate({ home })).toThrow(/Invalid memory entry in owner memory for polis shared at sequence 10/)
    expect(memory({ file: 'owner.md' })).toBe('# Owner\n\n## Preferences\n- Edited by hand\n')
  },
)
