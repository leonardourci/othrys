// Runs for: apps/server/agents, apps/server/github, apps/server/hooks, apps/server/setup/integrations-cli.ts
import { fakeGithubTools } from '../setup/github.ts'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeAll, expect, test } from 'vitest'
import { writeRecord } from '../setup/fixtures/write-record.ts'
import { startOthrys, until } from '../setup/othrys.ts'
import { createProject } from '../setup/projects.ts'

const github = join(
  tmpdir(),
  'github',
)
const hookGithub = join(
  tmpdir(),
  'hook-github',
)
const CONTEXT = join(
  import.meta.dirname,
  '..',
  '..',
  'dist',
  'setup',
  'hook-context.js',
)

beforeAll(() => {
  mkdirSync(
    hookGithub,
    { recursive: true },
  )
  mkdirSync(
    join(
      github,
      'o',
      'shop',
    ),
    { recursive: true },
  )
  process.env.OTHRYS_FAKE_GITHUB = github
  Object.assign(
    process.env,
    fakeGithubTools({ answers: 'gh-answers.mjs' }),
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

    const summary = ({ cwd = path }: { cwd?: string } = {}) => execFileSync(
      'node',
      [
        CONTEXT,
        titan.id,
      ],
      {
        cwd,
        env: {
          ...process.env,
          OTHRYS_FAKE_GITHUB: hookGithub,
        },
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
    const overview = summary()
    expect(overview).toContain('#7 Cart loses items (ana)')
    expect(overview).toContain('#9 Fix the cart (bo, changes requested)')
    expect(overview).toContain('#10 Cart cleanup (unknown, draft)')

    const api = await createProject({
      titan,
      name: 'api',
      landing: 'pr',
      remote: 'https://github.com/o/api.git',
    })
    const apiFolder = join(
      github,
      'o',
      'api',
    )
    mkdirSync(
      apiFolder,
      { recursive: true },
    )
    writeRecord({
      file: join(
        apiFolder,
        'repo-state.json',
      ),
      content: JSON.stringify({
        issues: { nodes: [] },
        pullRequests: {
          nodes: [
            {
              number: 11,
              title: 'Add endpoint',
              author: { login: 'ana' },
              isDraft: false,
              reviewDecision: 'APPROVED',
            },
            {
              number: 12,
              title: 'Add pagination',
              author: { login: 'bo' },
              isDraft: false,
              reviewDecision: 'REVIEW_REQUIRED',
            },
            {
              number: 13,
              title: 'Update API docs',
              author: { login: 'ana' },
              isDraft: false,
              reviewDecision: null,
            },
          ],
        },
      }),
    })
    await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--title',
        'Review API',
        '--project',
        'api',
      ],
    })
    await until({
      what: 'the newly active project to get its own repository overview',
      check: () => summary({ cwd: api }).includes('Add endpoint'),
    })
    const apiOverview = summary({ cwd: api })
    expect(apiOverview).toContain('open issues: none')
    expect(apiOverview).toContain('#11 Add endpoint (ana, approved)')
    expect(apiOverview).toContain('#12 Add pagination (bo, review required)')
    expect(apiOverview).toContain('#13 Update API docs (ana, no review decision)')
    expect(apiOverview).not.toContain('Cart loses items')
    expect(existsSync(join(
      hookGithub,
      'calls.jsonl',
    ))).toBe(false)

    const home = process.env.OTHRYS_HOME

    if (!home) {
      throw new Error('Missing scratch Othrys home')
    }

    const cache = join(
      home,
      'titans',
      titan.id,
      'github',
      'o__shop.json',
    )
    const fetchedAt = '2026-12-16T12:00:00.000Z'

    for (const damaged of [
      {
        fetchedAt: 'invalid',
        issues: [],
        pullRequests: [],
      },
      {
        fetchedAt,
        issues: [
          {
            number: 0,
            title: 'Missing number',
            author: 'ana',
          },
        ],
        pullRequests: [],
      },
      {
        fetchedAt,
        issues: [],
        pullRequests: [
          {
            number: 9,
            title: 'Fix the cart',
            author: 'bo',
            review: 'invalid',
          },
        ],
      },
      {
        issues: [null],
        pullRequests: [],
      },
      {
        fetchedAt,
        issues: [null],
        pullRequests: [],
      },
      {
        fetchedAt,
        issues: Array.from(
          { length: 51 },
          (
            _,
            index,
          ) => ({
            number: index + 1,
            title: 'Extra issue',
            author: 'ana',
          }),
        ),
        pullRequests: [],
      },
      {
        fetchedAt,
        issues: [],
        pullRequests: [
          {
            number: 9,
            title: 'Fix the cart',
            author: 'bo',
          },
        ],
      },
    ]) {
      writeRecord({
        file: cache,
        content: JSON.stringify(damaged),
      })
      const tasksOnly = summary()
      expect(tasksOnly).toContain('Fix the cart')
      expect(tasksOnly).not.toContain('GitHub o/shop')
    }
  },
)
