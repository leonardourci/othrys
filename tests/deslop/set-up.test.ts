// Runs for: apps/server/app/install-program.ts, apps/server/cli/commands/deslop.ts, apps/server/connection/commands/deslop-configuration.ts, apps/server/deslop
// Holds: setting deslop up in a project without it: what the newest deslop proposes and why, the accepted file as the task's text, and a configuration that only this computer has, with deslop installed when it is missing.
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { beforeAll, expect, test } from 'vitest'
import type { SetUpProposal } from '#deslop/model.ts'
import { configurationText, fakeNpm, projectAtGithub } from '../setup/deslop-project.ts'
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

  return place
}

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
    const before = readdirSync(path)
    const page = await titan.page()
    const { proposal } = await page.send({
      name: 'deslop-configuration',
      args: [
        'set-up',
        project,
      ],
    }) as unknown as { proposal: SetUpProposal }
    expect(JSON.parse(proposal.text)).toMatchObject({ commands: { test: 'npm run test' } })
    expect(proposal.reasons).toContainEqual({
      path: '/commands/test',
      value: 'npm run test',
      because: expect.stringContaining('package.json'),
    })
    expect(proposal.configuration.schemas.project.properties?.ciTimeoutMinutes?.title).toBe('GitHub checks time limit')
    expect(readdirSync(path)).toEqual(before)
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
    const before = readdirSync(path)
    const text = configurationText({ ciTimeoutMinutes: 90 })
    npm.goOffline()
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
    expect(readdirSync(path)).toEqual(before)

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
    })).error).toContain('has no GitHub repository in Settings')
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
