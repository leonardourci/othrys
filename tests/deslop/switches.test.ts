// Runs for: apps/server/cli/commands/deslop.ts, apps/server/deslop, apps/server/github/merge-evidence.ts
// Holds: the deslop command: which version each project has, where its configuration is and how its last review ended, switching a project, a Titan or a task, and the one task that brings a newer deslop in.
import { mkdirSync, utimesSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { beforeAll, expect, test } from 'vitest'
import { useFakeClock } from '../setup/clock.ts'
import { deslopRun } from '../setup/deslop.ts'
import { fakeGithubTools } from '../setup/github.ts'
import { startOthrys, until, type Othrys, type Titan } from '../setup/othrys.ts'
import { createProject } from '../setup/projects.ts'
import { columnOf, editSettings, savedSettings } from '../setup/settings-file.ts'

const github = join(
  process.env.TMPDIR!,
  'github',
)
let othrys: Othrys

const githubFile = ({
  repo,
  name,
  content,
}: {
  repo: string
  name: string
  content: unknown
}) => {
  const folder = join(
    github,
    repo,
  )
  mkdirSync(
    folder,
    { recursive: true },
  )
  writeFileSync(
    join(
      folder,
      name,
    ),
    JSON.stringify(content),
  )
}

beforeAll(async () => {
  githubFile({
    repo: 'leonardourci/deslop',
    name: 'releases.json',
    content: [{ tag_name: 'v0.10.0' }],
  })
  githubFile({
    repo: 'o/guarded',
    name: 'evidence.json',
    content: {
      rules: [
        {
          type: 'required_status_checks',
          parameters: { required_status_checks: [{ context: 'deslop' }] },
        },
      ],
    },
  })
  process.env.OTHRYS_FAKE_GITHUB = github
  Object.assign(
    process.env,
    fakeGithubTools({ answers: 'gh-answers.mjs' }),
  )
  othrys = await startOthrys()
})

const projectWith = async ({
  titan,
  name,
  version,
  repo,
}: {
  titan: Titan
  name: string
  version?: string
  repo?: string
}) => {
  const path = await createProject({
    titan,
    landing: 'pr',
    name,
  })

  if (version) {
    writeFileSync(
      join(
        path,
        'deslop.config.json',
      ),
      '{}',
    )
    writeFileSync(
      join(
        path,
        'package.json',
      ),
      JSON.stringify({
        name,
        devDependencies: { deslop: `https://github.com/leonardourci/deslop/releases/download/v${version}/deslop.tgz` },
      }),
    )
  }

  if (repo) {
    editSettings({
      change: ({ document }) => {
        document.projects[columnOf({ path })!]!.github = [repo]
      },
    })
  }
}

const deslop = ({
  titan,
  args = [],
}: {
  titan: Titan
  args?: string[]
}) => titan.owner({
  args: [
    'deslop',
    ...args,
  ],
})

const rowOf = ({
  answer,
  name,
}: {
  answer: Awaited<ReturnType<typeof deslop>>
  name: string
}) => (answer.projects as { name: string }[]).find(project => project.name === name)

test(
  'the list names the version of each project and offers an update to an older one, and a project is switched off and on again',
  async () => {
    const titan = await othrys.titan()
    await projectWith({
      titan,
      name: 'old',
      version: '0.9.1',
      repo: 'o/guarded',
    })
    await projectWith({
      titan,
      name: 'new',
      version: '0.10.0',
    })
    await projectWith({
      titan,
      name: 'without',
    })
    const listed = await deslop({ titan })
    expect(rowOf({
      answer: listed,
      name: 'old',
    })).toMatchObject({
      config: { inRepository: true },
      on: true,
      version: '0.9.1',
      update: '0.10.0',
    })
    const current = rowOf({
      answer: listed,
      name: 'new',
    })
    expect(current).toMatchObject({ version: '0.10.0' })
    expect(current).not.toHaveProperty('update')
    expect(rowOf({
      answer: listed,
      name: 'without',
    })).not.toHaveProperty('config')

    const off = await deslop({
      titan,
      args: [
        '--off',
        '--project',
        'old',
      ],
    })
    expect(rowOf({
      answer: off,
      name: 'old',
    })).toMatchObject({ on: false })
    expect(savedSettings().projects.old!.deslop).toBe(false)

    await deslop({
      titan,
      args: [
        '--on',
        '--project',
        'old',
      ],
    })
    expect(savedSettings().projects.old).not.toHaveProperty('deslop')
  },
)

test(
  'one project says which file holds its configuration, whether GitHub asks for deslop, and how its last review ended',
  async () => {
    const titan = await othrys.titan()
    await projectWith({
      titan,
      name: 'looked-at',
      version: '0.10.0',
      repo: 'o/guarded',
    })
    const look = ({ name }: { name: string }) => deslop({
      titan,
      args: [
        '--project',
        name,
      ],
    })
    const before = await look({ name: 'looked-at' })
    expect(before).toMatchObject({
      config: { inRepository: true },
      required: true,
    })
    expect(before.config.path).toMatch(/looked-at\/deslop\.config\.json$/)
    expect(before).not.toHaveProperty('last')

    const ended = ({
      branch,
      kind,
      number,
    }: {
      branch: string
      kind: 'passed' | 'failed'
      number?: number
    }) => deslopRun({
      checkout: join(
        process.env.TMPDIR!,
        'checkout-of-nobody',
      ),
      repository: 'o--guarded',
      branch,
      kind,
      number,
    }).record
    const older = ended({
      branch: 'poseidon/first',
      kind: 'passed',
      number: 7,
    })
    const longAgo = new Date('2026-01-05T10:00:00Z')
    utimesSync(
      older,
      longAgo,
      longAgo,
    )
    ended({
      branch: 'poseidon/second',
      kind: 'failed',
    })
    expect((await look({ name: 'looked-at' })).last).toMatchObject({
      name: 'poseidon/second',
      state: 'failed',
      failure: 'tests',
    })

    await projectWith({
      titan,
      name: 'on-this-computer',
      repo: 'o/private',
    })
    const own = join(
      homedir(),
      '.deslop',
      'repos',
      'o--private',
    )
    mkdirSync(
      own,
      { recursive: true },
    )
    writeFileSync(
      join(
        own,
        'config.json',
      ),
      '{}',
    )
    expect(await look({ name: 'on-this-computer' })).toMatchObject({
      config: {
        path: join(
          own,
          'config.json',
        ),
        inRepository: false,
      },
      required: false,
    })
  },
)

test(
  'a whole Titan is switched off and on again, and a command without one clear place is refused',
  async () => {
    const titan = await othrys.titan()
    const other = await othrys.titan()
    const off = await deslop({
      titan,
      args: [
        '--off',
        '--whole-titan',
      ],
    })
    expect(off.titans).toEqual(expect.arrayContaining([
      {
        id: titan.id,
        on: false,
      },
      {
        id: other.id,
        on: true,
      },
    ]))
    await deslop({
      titan,
      args: [
        '--on',
        '--whole-titan',
      ],
    })
    expect(savedSettings().titans[titan.id]).not.toHaveProperty('deslop')

    for (const args of [
      ['--off'],
      [
        '--off',
        '--whole-titan',
        '--project',
        'old',
      ],
      [
        '--update',
        '--whole-titan',
      ],
      [
        '--off',
        '--project',
        'nowhere',
      ],
    ]) {
      expect((await titan.ownerRefused({
        args: [
          'deslop',
          ...args,
        ],
      })).error).toBeTruthy()
    }
  },
)

test(
  'an update starts one task whose worker gets the old and the new version, and a second press finds that task',
  async () => {
    const titan = await othrys.titan()
    await projectWith({
      titan,
      name: 'behind',
      version: '0.2.1',
    })
    const update = [
      '--update',
      '--project',
      'behind',
    ]
    const first = await deslop({
      titan,
      args: update,
    })
    const second = await deslop({
      titan,
      args: update,
    })
    expect(second.task).toBe(first.task)
    expect(rowOf({
      answer: second,
      name: 'behind',
    })).toMatchObject({
      task: {
        titan: titan.id,
        id: first.task,
        title: 'Update deslop to 0.10.0',
      },
    })
    await until({
      what: 'the worker to read what to do',
      check: () => othrys.claude.sessions.some(({
        env,
        received,
      }) => env.OTHRYS_TASK === first.task
        && received.some(text => text.includes('Update deslop in this repository from 0.2.1 to 0.10.0.')
          && text.includes('releases/download/v0.10.0/deslop.tgz'))),
    })
  },
)

test(
  'setting deslop up starts one task whose worker gets the install instructions',
  async () => {
    const titan = await othrys.titan()
    await projectWith({
      titan,
      name: 'bare',
    })
    const started = await deslop({
      titan,
      args: [
        '--set-up',
        '--project',
        'bare',
      ],
    })
    expect(rowOf({
      answer: started,
      name: 'bare',
    })).toMatchObject({
      task: {
        id: started.task,
        title: 'Set up deslop 0.10.0',
      },
    })
    await until({
      what: 'the worker to read what to do',
      check: () => othrys.claude.sessions.some(({
        env,
        received,
      }) => env.OTHRYS_TASK === started.task
        && received.some(text => text.includes('Set deslop up in this repository.')
          && text.includes('releases/download/v0.10.0/deslop.tgz'))),
    })
  },
)

test(
  'the newest release is asked for once an hour, and again a minute after GitHub gave no answer',
  async () => {
    const titan = await othrys.titan()
    const clock = useFakeClock({
      now: '2099-01-01T10:00:00.000Z',
      dateOnly: true,
    })
    const releasesAre = ({ content }: { content: unknown }) => githubFile({
      repo: 'leonardourci/deslop',
      name: 'releases.json',
      content,
    })

    const newestAt = async ({ at }: { at: string }) => {
      clock.set({ at })

      return (await deslop({ titan })).newest
    }

    releasesAre({ content: [] })
    await newestAt({ at: '2099-01-01T10:00:00.000Z' })
    releasesAre({ content: [{ tag_name: 'v0.11.0' }] })
    expect(await newestAt({ at: '2099-01-01T10:00:30.000Z' })).not.toBe('0.11.0')
    expect(await newestAt({ at: '2099-01-01T10:01:01.000Z' })).toBe('0.11.0')
    releasesAre({ content: [{ tag_name: 'v0.10.0' }] })
    expect(await newestAt({ at: '2099-01-01T11:00:00.000Z' })).toBe('0.11.0')
    expect(await newestAt({ at: '2099-01-01T11:02:00.000Z' })).toBe('0.10.0')
  },
)
