// Runs for: apps/server/app/install-program.ts, apps/server/cli/commands/deslop.ts, apps/server/connection/commands/deslop-configuration.ts, apps/server/deslop
// Holds: setting deslop up in a project without it: what the newest deslop proposes and why, the accepted file as the task's text, and a configuration that only this computer has, with deslop installed when it is missing.
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeAll, expect, test } from 'vitest'
import type { SetUpProposal } from '#deslop/model.ts'
import { configurationText, fakeNpm, installDeslop, projectAtGithub } from '../setup/deslop-project.ts'
import { fakeGithubTools } from '../setup/github.ts'
import { startOthrys, until, type Othrys, type Titan } from '../setup/othrys.ts'
import { createProject } from '../setup/projects.ts'
import { columnOf, editSettings } from '../setup/settings-file.ts'

const NEWEST = 'https://github.com/leonardourci/deslop/releases/download/v0.10.0/deslop.tgz'
let othrys: Othrys
let npm: ReturnType<typeof fakeNpm>

beforeAll(async () => {
  const github = join(
    process.env.TMPDIR!,
    'github',
  )
  const releases = join(
    github,
    'leonardourci',
    'deslop',
  )
  mkdirSync(
    releases,
    { recursive: true },
  )
  writeFileSync(
    join(
      releases,
      'releases.json',
    ),
    JSON.stringify([{ tag_name: 'v0.10.0' }]),
  )
  process.env.OTHRYS_FAKE_GITHUB = github
  Object.assign(
    process.env,
    fakeGithubTools({ answers: 'gh-answers.mjs' }),
  )
  npm = fakeNpm()
  othrys = await startOthrys()
})

afterEach(() => {
  npm.goOnline()
})

const bareProject = async ({
  titan,
  name,
}: {
  titan: Titan
  name: string
}) => {
  const place = await projectAtGithub({
    titan,
    name,
  })
  writeFileSync(
    join(
      place.path,
      'package.json',
    ),
    JSON.stringify({
      name,
      scripts: { test: 'vitest run' },
    }),
  )
  const workflows = join(
    place.path,
    '.github',
    'workflows',
  )
  mkdirSync(
    workflows,
    { recursive: true },
  )
  writeFileSync(
    join(
      workflows,
      'ci.yml',
    ),
    'on: pull_request\njobs:\n  test:\n    runs-on: ubuntu-latest\n    steps: []\n',
  )

  return place
}

const contentOf = ({ path }: { path: string }) => Object.fromEntries(readdirSync(
  path,
  {
    recursive: true,
    encoding: 'utf8',
  },
).filter(file => !file.startsWith('.git/') && statSync(join(
  path,
  file,
)).isFile())
  .map(file => [
    file,
    readFileSync(
      join(
        path,
        file,
      ),
      'utf8',
    ),
  ]))

const savedHere = ({ name }: { name: string }) => join(
  homedir(),
  '.deslop',
  'repos',
  `o--${name}`,
  'config.json',
)

test(
  'the newest deslop proposes a configuration with its reasons, and changes nothing in the project',
  async () => {
    const titan = await othrys.titan()
    const {
      path,
      project,
    } = await bareProject({
      titan,
      name: 'proposed',
    })
    const before = contentOf({ path })
    const page = await titan.page()
    const ask = () => page.send({
      name: 'deslop-configuration',
      args: [
        'set-up',
        project,
      ],
    })
    npm.goOffline()
    expect(await ask()).toMatchObject({
      type: 'error',
      error: 'npm could not run deslop (ENOTFOUND)',
    })
    npm.goOnline()
    const { proposal } = await ask() as unknown as { proposal: SetUpProposal }
    expect(JSON.parse(proposal.text)).toMatchObject({ commands: { test: 'npm run test' } })
    expect(proposal.reasons).toContainEqual({
      path: '/commands/test',
      value: 'npm run test',
      because: expect.stringContaining('package.json'),
    })
    expect(proposal.reasons).toContainEqual({
      path: '/kinds/1/checks/0',
      value: 'test',
      because: expect.stringContaining('.github/workflows/ci.yml'),
    })
    expect(proposal.configuration.schemas.project.properties?.ciTimeoutMinutes?.title).toBe('GitHub checks time limit')
    expect(contentOf({ path })).toEqual(before)
    const asked = npm.calls().filter(call => call.startsWith('exec'))
    expect(asked.length).toBeGreaterThan(0)
    expect(asked.filter(call => !call.includes(`--package=${NEWEST}`))).toEqual([])
  },
)

test(
  'the worker that sets deslop up gets exactly the accepted file, and no task starts for a wrong one',
  async () => {
    const titan = await othrys.titan()
    const project = columnOf({
      path: await createProject({
        titan,
        landing: 'pr',
        name: 'accepted',
      }),
    })!
    const setUp = ({ text }: { text: string }) => ({
      args: [
        'deslop',
        '--set-up',
        '--project',
        project,
        '--configuration',
        text,
      ],
    })
    const tasks = () => Object.values(othrys.home().scopes[titan.id]!.state.cards)
      .filter(card => card.project === project)
    const wrong = configurationText({ ciTimeoutMinutes: -5 })
    expect(await titan.ownerRefused(setUp({ text: wrong }))).toMatchObject({
      code: 'VALIDATION_ERROR',
      error: expect.stringContaining('ciTimeoutMinutes'),
    })
    expect(tasks()).toEqual([])

    const text = configurationText({ ciTimeoutMinutes: 90 })
    const { task } = await titan.owner(setUp({ text }))
    await until({
      what: 'the worker to read the accepted file',
      check: () => othrys.claude.sessions.some(({
        env,
        received,
      }) => env.OTHRYS_TASK === task && received.some(message => message.includes(text))),
    })
  },
)

test(
  'a configuration only for this computer is saved after deslop is installed, and nothing is saved when that fails',
  async () => {
    const titan = await othrys.titan()
    const setUp = ({
      project,
      text,
    }: {
      project: string
      text: string
    }) => ({
      args: [
        'deslop',
        '--set-up',
        '--on-this-computer',
        '--project',
        project,
        '--configuration',
        text,
      ],
    })
    const {
      path,
      project,
    } = await bareProject({
      titan,
      name: 'here',
    })
    const before = contentOf({ path })
    const text = configurationText({ ciTimeoutMinutes: 90 })
    rmSync(
      npm.program,
      { force: true },
    )
    npm.goOffline({ only: 'install' })
    const failed = await titan.ownerRefused(setUp({
      project,
      text,
    }))
    expect(failed.error).toBe('npm could not install deslop (ENOTFOUND)')
    expect(existsSync(savedHere({ name: 'here' }))).toBe(false)

    npm.goOnline()
    const { projects } = await titan.owner(setUp({
      project,
      text,
    }))
    expect(projects).toContainEqual(expect.objectContaining({
      name: project,
      config: {
        path: savedHere({ name: 'here' }),
        inRepository: false,
      },
    }))
    expect(readFileSync(
      savedHere({ name: 'here' }),
      'utf8',
    )).toBe(text)
    expect(contentOf({ path })).toEqual(before)

    rmSync(npm.program)
    writeFileSync(
      npm.program,
      '#!/bin/sh\necho mine\n',
      { mode: 0o755 },
    )
    const installs = () => npm.calls().filter(call => call.startsWith('install'))
    const installed = installs().length
    const { project: second } = await bareProject({
      titan,
      name: 'second',
    })
    await titan.owner(setUp({
      project: second,
      text,
    }))
    expect(existsSync(savedHere({ name: 'second' }))).toBe(true)
    expect(installs()).toHaveLength(installed)
    expect(readFileSync(
      npm.program,
      'utf8',
    )).toContain('mine')
  },
)

test(
  'a project without a GitHub repository gets no configuration on this computer, and the options belong to setting up',
  async () => {
    const titan = await othrys.titan()
    const { project } = await bareProject({
      titan,
      name: 'nowhere',
    })
    editSettings({
      change: ({ document }) => {
        delete document.projects[project]!.github
      },
    })
    expect((await titan.ownerRefused({
      args: [
        'deslop',
        '--set-up',
        '--on-this-computer',
        '--project',
        project,
      ],
    })).error).toContain('belongs to no GitHub repository that it has in Settings')
    expect((await titan.ownerRefused({
      args: [
        'deslop',
        '--update',
        '--on-this-computer',
        '--project',
        project,
      ],
    })).error).toContain('belong to --set-up')
  },
)

test(
  'a set-up sent twice is done once, and one that comes after another set-up is refused with the reason',
  async () => {
    const titan = await othrys.titan()
    const text = configurationText({ ciTimeoutMinutes: 90 })
    const setUp = ({
      project,
      id,
      here = false,
    }: {
      project: string
      id: string
      here?: boolean
    }) => ({
      args: [
        'deslop',
        '--set-up',
        '--project',
        project,
        '--configuration',
        text,
        '--event-id',
        id,
        ...here ? ['--on-this-computer'] : [],
      ],
    })
    const task = columnOf({
      path: await createProject({
        titan,
        landing: 'pr',
        name: 'twice',
      }),
    })!
    const first = await titan.owner(setUp({
      project: task,
      id: 'set-up-twice',
    }))
    const again = await titan.owner(setUp({
      project: task,
      id: 'set-up-twice',
    }))
    expect(again.task).toBe(first.task)
    expect(await titan.ownerRefused(setUp({
      project: task,
      id: 'from-another-device',
    }))).toMatchObject({
      code: 'CONFLICT',
      error: expect.stringContaining('already changes deslop'),
    })

    const {
      path,
      project,
    } = await bareProject({
      titan,
      name: 'resent',
    })

    writeFileSync(
      npm.program,
      '#!/bin/sh\necho mine\n',
      { mode: 0o755 },
    )

    for (const id of [
      'here-first',
      'here-again',
    ]) {
      await titan.owner(setUp({
        project,
        id,
        here: true,
      }))
    }

    rmSync(savedHere({ name: 'resent' }))
    writeFileSync(
      join(
        path,
        'deslop.config.json',
      ),
      configurationText(),
    )

    for (const here of [
      true,
      false,
    ]) {
      installDeslop({ path })
      expect(await titan.ownerRefused(setUp({
        project,
        id: `late-${here}`,
        here,
      }))).toMatchObject({
        code: 'CONFLICT',
        error: expect.stringContaining('has a deslop configuration by now'),
      })
    }

    expect(existsSync(savedHere({ name: 'resent' }))).toBe(false)
  },
)

test(
  'the deslop of this computer never answers for a repository, and a folder that is written with capitals is found',
  async () => {
    const titan = await othrys.titan()
    const {
      path,
      project,
    } = await bareProject({
      titan,
      name: 'capitals',
    })
    const page = await titan.page()
    const read = () => page.send({
      name: 'deslop-configuration',
      args: [
        'read',
        project,
      ],
    })
    const folder = join(
      homedir(),
      '.deslop',
      'repos',
      'O--Capitals',
    )
    mkdirSync(
      folder,
      { recursive: true },
    )
    writeFileSync(
      join(
        folder,
        'config.json',
      ),
      configurationText(),
    )
    const { projects } = await titan.owner({ args: ['deslop'] })
    expect(projects).toContainEqual(expect.objectContaining({
      name: project,
      config: {
        path: join(
          folder,
          'config.json',
        ),
        inRepository: false,
      },
    }))

    writeFileSync(
      npm.program,
      '#!/bin/sh\necho mine\n',
      { mode: 0o755 },
    )
    writeFileSync(
      join(
        path,
        'deslop.config.json',
      ),
      configurationText(),
    )
    expect(await read()).toMatchObject({
      type: 'error',
      error: expect.stringContaining('not installed in this project’s folder'),
    })
  },
)
