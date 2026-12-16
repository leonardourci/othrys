import { execFileSync } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { beforeAll, expect, test } from 'vitest'
import { writeRecord } from './setup/fixtures/write-record.ts'
import { startOthrys, until } from './setup/othrys.ts'
import { createProject } from './setup/projects.ts'

const github = join(
  process.env.TMPDIR!,
  'github',
)
const CONTEXT = join(
  import.meta.dirname,
  '..',
  'dist',
  'setup',
  'hook-context.js',
)

beforeAll(() => {
  mkdirSync(
    join(
      github,
      'o',
      'shop',
    ),
    { recursive: true },
  )
  process.env.OTHRYS_FAKE_GITHUB = github
  process.env.OTHRYS_GH_AXI = join(
    import.meta.dirname,
    'setup',
    'fixtures',
    'gh-axi.mjs',
  )
})

test(
  'session start lists the open issues and pull requests of the repository of a project with a live task',
  async () => {
    writeRecord({
      file: join(
        github,
        'o',
        'shop',
        'repo-state.json',
      ),
      content: JSON.stringify({
        issues: {
          nodes: [
            {
              number: 7,
              title: 'Cart loses items',
              author: { login: 'ana' },
            },
          ],
        },
        pullRequests: {
          nodes: [
            {
              number: 9,
              title: 'Fix the cart',
              author: { login: 'bo' },
              isDraft: false,
              reviewDecision: 'CHANGES_REQUESTED',
            },
            {
              number: 10,
              title: 'Cart cleanup',
              author: null,
              isDraft: true,
              reviewDecision: null,
            },
          ],
        },
      }),
    })
    const othrys = await startOthrys()
    const titan = await othrys.titan()
    const path = await createProject({
      titan,
      landing: 'pr',
      remote: 'https://github.com/o/shop.git',
    })

    const summary = () => execFileSync(
      'node',
      [
        CONTEXT,
        titan.id,
      ],
      {
        cwd: path,
        encoding: 'utf8',
      },
    )

    expect(summary()).not.toContain('Cart loses items')
    await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--title',
        'Fix the cart',
        '--project',
        'shop',
      ],
    })
    await until({
      what: 'the repository state to be cached',
      check: () => summary().includes('Cart loses items'),
    })
    expect(summary()).toContain('#7 Cart loses items (ana)')
    expect(summary()).toContain('#9 Fix the cart (bo, changes requested)')
    expect(summary()).toContain('#10 Cart cleanup (unknown, draft)')
  },
)
