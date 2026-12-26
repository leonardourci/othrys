// Runs for: apps/server/agents, apps/server/github, apps/server/hooks, apps/server/setup/integrations-cli.ts
import { fakeGithubTools } from '../setup/github.ts'
import { execFile, execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { beforeAll, expect, test } from 'vitest'
import { writeRecord } from '../setup/fixtures/write-record.ts'
import { startOthrys, until, type Othrys } from '../setup/othrys.ts'
import { createProject } from '../setup/projects.ts'
import { editSettings } from '../setup/settings-file.ts'

const github = join(
  tmpdir(),
  'github',
)
const hookGithub = join(
  tmpdir(),
  'hook-github',
)
const DIST = join(
  import.meta.dirname,
  '..',
  '..',
  'dist',
)
const CONTEXT = join(
  DIST,
  'setup',
  'hook-context.js',
)

let othrys: Othrys

beforeAll(async () => {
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
  othrys = await startOthrys()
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

test(
  'a worker and Titan look up what is open in a project, GitHub is asked once in five minutes, and an old list says so',
  async () => {
    const folder = join(
      github,
      'o',
      'kiosk',
    )
    mkdirSync(
      folder,
      { recursive: true },
    )
    const answer = join(
      folder,
      'repo-state.json',
    )
    const answerWith = ({ issue }: { issue: string }) => writeRecord({
      file: answer,
      content: JSON.stringify({
        issues: {
          nodes: [
            {
              number: 7,
              title: issue,
              author: { login: 'ana' },
            },
          ],
        },
        pullRequests: {
          nodes: [
            {
              number: 9,
              title: 'Print the whole receipt',
              author: { login: 'bo' },
              isDraft: true,
              reviewDecision: null,
            },
          ],
        },
      }),
    })
    answerWith({ issue: 'Receipt is cut off' })
    const titan = await othrys.titan()
    const repo = await createProject({
      titan,
      name: 'kiosk',
      landing: 'pr',
    })
    editSettings({
      change: ({ document }) => {
        document.projects.kiosk!.github = ['o/kiosk']
      },
    })

    const lookUp = async () => {
      const { repositories } = await titan.owner({
        args: [
          'github',
          '--project',
          'kiosk',
        ],
      }) as { repositories: Record<string, unknown>[] }

      return repositories
    }

    const listed = ({ issue }: { issue: string }) => ({
      repository: 'o/kiosk',
      issues: [`#7 ${issue} (ana)`],
      pullRequests: ['#9 Print the whole receipt (bo, draft)'],
    })
    await until({
      what: 'the project to have its repository',
      check: async () => (await lookUp()).length === 1,
    })
    const [first] = await lookUp()
    expect(first).toMatchObject(listed({ issue: 'Receipt is cut off' }))
    expect(first).not.toHaveProperty('problem')

    answerWith({ issue: 'Receipt is blank' })
    expect.soft(await lookUp()).toEqual([first])

    const home = process.env.OTHRYS_HOME
    expect.assert(home)
    const cache = join(
      home,
      'titans',
      titan.id,
      'github',
      'o__kiosk.json',
    )
    const longAgo = '2026-01-05T10:00:00.000Z'
    const age = () => writeRecord({
      file: cache,
      content: JSON.stringify({
        ...JSON.parse(readFileSync(
          cache,
          'utf8',
        )),
        fetchedAt: longAgo,
      }),
    })
    age()
    const [renewed] = await lookUp()
    expect.soft(renewed).toMatchObject(listed({ issue: 'Receipt is blank' }))
    expect.soft(renewed).not.toHaveProperty('problem')

    rmSync(answer)
    age()
    expect.soft(await lookUp()).toEqual([
      {
        ...listed({ issue: 'Receipt is blank' }),
        read: longAgo,
        problem: expect.stringContaining('GitHub gave no new answer'),
      },
    ])

    expect((await titan.ownerRefused({
      args: [
        'github',
        '--project',
        'nowhere',
      ],
    })).error).toContain('no project named nowhere')

    const fromTerminalIn = ({ cwd }: { cwd: string }) => promisify(execFile)(
      process.execPath,
      [
        join(
          DIST,
          'cli',
          'othrys.js',
        ),
        'github',
        '--titan',
        titan.id,
        '--json',
      ],
      {
        cwd,
        env: process.env,
      },
    )
    expect(JSON.parse((await fromTerminalIn({ cwd: repo })).stdout)).toMatchObject({
      project: 'kiosk',
      repositories: [listed({ issue: 'Receipt is blank' })],
    })
    await expect(fromTerminalIn({ cwd: tmpdir() })).rejects.toMatchObject({ stderr: expect.stringContaining('no project to look up') })

    await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--title',
        'Fix the receipt',
        '--key',
        'receipt',
        '--project',
        'kiosk',
      ],
    })
    const { agent } = await titan.owner({
      args: [
        'task',
        'start',
        'receipt',
        '--harness',
        'claude',
      ],
    })
    const worker = await titan.agent({ cwd: agent.folder })
    expect.soft(worker.received[0]).toContain('`othrys github`')
    expect((await titan.as({ session: worker }).run({ args: ['github'] })).repositories[0])
      .toMatchObject(listed({ issue: 'Receipt is blank' }))
  },
)
