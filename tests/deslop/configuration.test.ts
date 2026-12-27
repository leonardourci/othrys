// Runs for: apps/server/connection/commands/deslop-configuration.ts, apps/server/deslop, apps/server/github/file-change.ts
// Holds: a project's deslop configuration, read, checked and written by the project's own deslop: the change of a repository's file as one pull request with one card, and the files on this computer saved at once.
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { beforeAll, expect, onTestFinished, test, vi } from 'vitest'
import type { ConfigurationCheck, DeslopConfiguration, WaitingConfiguration } from '#deslop/model.ts'
import { loadTitan } from '#store/store.ts'
import { configurationText, configuredProject, installDeslop } from '../setup/deslop-project.ts'
import { writeRecord } from '../setup/fixtures/write-record.ts'
import { fakeGithubTools } from '../setup/github.ts'
import { startOthrys, until, type Othrys, type Titan } from '../setup/othrys.ts'
import { processAlarms } from '../setup/process-alarms.ts'
import { editSettings } from '../setup/settings-file.ts'

const github = join(
  process.env.TMPDIR!,
  'github',
)
let othrys: Othrys

beforeAll(async () => {
  mkdirSync(
    github,
    { recursive: true },
  )
  process.env.OTHRYS_FAKE_GITHUB = github
  Object.assign(
    process.env,
    fakeGithubTools({ answers: 'gh-answers.mjs' }),
  )
  othrys = await startOthrys()
})

type Ready = Exclude<DeslopConfiguration, { state: 'too-old' }>

interface Answer {
  type: string
  code?: string
  error?: string
  configuration?: DeslopConfiguration
  check?: ConfigurationCheck
  waiting?: WaitingConfiguration
}

const jsonFile = ({ path }: { path: string }) => JSON.parse(readFileSync(
  path,
  'utf8',
))

const projectOnPage = async ({
  titan,
  name,
  text,
}: {
  titan: Titan
  name: string
  text?: string
}) => {
  const place = await configuredProject({
    titan,
    github,
    name,
    text,
  })
  const page = await titan.page()
  const ask = async ({
    action,
    values = [],
  }: {
    action: string
    values?: string[]
  }) => await page.send({
    name: 'deslop-configuration',
    args: [
      action,
      place.project,
      ...values,
    ],
  }) as Answer
  const read = async () => (await ask({ action: 'read' })).configuration as Ready
  const propose = ({
    text,
    before,
  }: {
    text: string
    before: string
  }) => ask({
    action: 'propose',
    values: [
      text,
      before,
    ],
  })
  const branches = (): Record<string, Record<string, string>> => jsonFile({
    path: join(
      place.folder,
      'files.json',
    ),
  })
  const pullRequests = () => readdirSync(place.folder).filter(file => /^\d+\.json$/.test(file))
  const cards = () => Object.values(loadTitan({ titanId: titan.id }).state.cards)
    .filter(card => card.project === place.project)

  return {
    ...place,
    ask,
    read,
    propose,
    branches,
    pullRequests,
    cards,
    shownHash: async () => (await read()).files.find(({ active }) => active)!.sha256!,
    close: ({ number }: { number: number }) => {
      const path = join(
        place.folder,
        `${number}.json`,
      )
      writeRecord({
        file: path,
        content: JSON.stringify({
          ...jsonFile({ path }),
          state: 'closed',
        }),
      })
    },
  }
}

test(
  'the page gets the files, names and mistakes from the project’s own deslop, and hears when that is too old or missing',
  async () => {
    const titan = await othrys.titan()
    const {
      path,
      ask,
      read,
    } = await projectOnPage({
      titan,
      name: 'read',
    })
    const configuration = await read()
    expect(configuration.files.find(({ active }) => active)).toMatchObject({
      scope: 'project',
      text: configurationText(),
      errors: [],
    })
    expect(configuration.schemas.project.properties?.ciTimeoutMinutes?.title).toBe('GitHub checks time limit')
    expect(configuration.waiting).toBeUndefined()

    const { check } = await ask({
      action: 'check',
      values: [
        'project',
        configurationText({ ciTimeoutMinutes: -5 }),
      ],
    })
    const line = configurationText({ ciTimeoutMinutes: -5 }).split('\n')
      .findIndex(text => text.includes('ciTimeoutMinutes')) + 1
    expect(check?.errors).toEqual([
      expect.objectContaining({
        path: '/ciTimeoutMinutes',
        line,
      }),
    ])

    installDeslop({
      path,
      script: 'printf \'Unknown or incomplete option: --json\\ncode: USAGE\\n\'; exit 1',
    })
    expect(await read()).toEqual({ state: 'too-old' })
    rmSync(
      join(
        path,
        'node_modules',
      ),
      { recursive: true },
    )
    expect(await ask({ action: 'read' })).toMatchObject({
      type: 'error',
      code: 'NOT_FOUND',
      error: expect.stringContaining('not installed'),
    })
  },
)

test(
  'a changed configuration is one pull request on one card without a worker, later changes join both, and Titan hears once when it is green',
  async () => {
    const titan = await othrys.titan()
    const session = await titan.chat({ text: 'Watch the projects' })
    const {
      file,
      folder,
      read,
      propose,
      shownHash,
      branches,
      pullRequests,
      cards,
    } = await projectOnPage({
      titan,
      name: 'change',
    })
    const slower = configurationText({ ciTimeoutMinutes: 90 })
    const shown = await shownHash()
    const { waiting: first } = await propose({
      text: slower,
      before: shown,
    })
    const { waiting: pressedAgain } = await propose({
      text: slower,
      before: shown,
    })
    expect(pressedAgain?.number).toBe(first!.number)
    const [branch] = Object.keys(branches()).filter(name => name !== 'main')
    expect(Object.keys(branches())).toHaveLength(2)
    expect(branches()[branch!]!['deslop.config.json']).toBe(slower)
    expect(branches().main!['deslop.config.json']).toBe(configurationText())
    expect(readFileSync(
      file,
      'utf8',
    )).toBe(configurationText())

    const [card] = cards()
    expect(cards()).toHaveLength(1)
    expect(card).toMatchObject({
      title: 'change: deslop “GitHub checks time limit” 60 → 90 minutes',
      brief: expect.stringContaining('+  "ciTimeoutMinutes": 90'),
      links: [{ url: `https://github.com/o/change/pull/${first!.number}` }],
      sessionIds: [],
    })

    const both = configurationText({
      ciTimeoutMinutes: 90,
      agentTimeoutMinutes: 30,
    })
    const { waiting: second } = await propose({
      text: both,
      before: first!.sha256,
    })
    expect(second?.number).toBe(first!.number)
    expect((await read()).waiting).toEqual({
      ...second,
      text: both,
      errors: [],
    })
    expect(pullRequests()).toEqual([`${first!.number}.json`])
    expect(cards()).toHaveLength(1)
    expect(cards()[0]).toMatchObject({
      id: card!.id,
      title: 'change: 2 deslop settings changed',
      brief: expect.stringContaining('+  "agentTimeoutMinutes": 30'),
    })
    expect(await propose({
      text: configurationText({ ciTimeoutMinutes: 45 }),
      before: first!.sha256,
    })).toMatchObject({
      type: 'error',
      code: 'CONFLICT',
    })

    const path = join(
      folder,
      `${first!.number}.json`,
    )
    writeRecord({
      file: path,
      content: JSON.stringify({
        ...jsonFile({ path }),
        checks: '1 passed, 0 failed, 1 total',
      }),
    })
    const refresh = () => titan.owner({
      args: [
        'task',
        'refresh-links',
        card!.id,
      ],
    })
    const green = () => session.received.filter(text => text.includes(`pull/${first!.number} green`))
    await refresh()
    await until({
      what: 'Titan to hear that the change is green',
      check: () => green().length > 0,
    })
    await processAlarms({
      titan,
      task: card!.id,
    })
    const told = green().length
    await refresh()
    await titan.chat({ text: 'Is there anything else?' })
    expect(green()).toHaveLength(told)
  },
)

test(
  'the card says which one setting changed, and a change after a closed pull request gets a new one',
  async () => {
    const titan = await othrys.titan()
    const {
      propose,
      shownHash,
      cards,
      close,
    } = await projectOnPage({
      titan,
      name: 'titles',
    })
    const shown = await shownHash()
    const numbers = new Set<number>()

    for (const [
      value,
      title,
    ] of [
        [
          { reReview: true },
          'titles: deslop “Review fixes again” off → on',
        ],
        [
          { commands: { tests: 'pnpm test' } },
          'titles: deslop “Commands” changed',
        ],
        [
          { ciTimeoutMinutes: 60 },
          'titles: no deslop setting changed',
        ],
        [
          { reReview: true },
          'titles: deslop “Review fixes again” off → on',
        ],
      ] as const) {
      const { waiting } = await propose({
        text: configurationText(value),
        before: shown,
      })
      const card = cards().find(({ links }) => links.some(({ number }) =>
        number === waiting!.number))
      expect(card?.title).toBe(title)
      numbers.add(waiting!.number)
      close({ number: waiting!.number })
    }

    expect(numbers.size).toBe(4)
    expect(cards()).toHaveLength(4)

    const words = await projectOnPage({
      titan,
      name: 'words',
      text: configurationText({ tryNotes: 'Open the shop.' }),
    })
    await words.propose({
      text: configurationText({ tryNotes: 'Open the shop and fill the cart.' }),
      before: await words.shownHash(),
    })
    expect(words.cards()[0]?.title).toBe('words: deslop “Trial instructions” changed')
  },
)

test(
  'nothing is opened for a mistake or when GitHub has another file than the page shows, and a stranger’s branch is not the waiting change',
  async () => {
    const titan = await othrys.titan()
    const {
      folder,
      read,
      propose,
      shownHash,
      branches,
      pullRequests,
      cards,
    } = await projectOnPage({
      titan,
      name: 'refused',
    })
    const shown = await shownHash()
    expect(await propose({
      text: configurationText({ ciTimeoutMinutes: -5 }),
      before: shown,
    })).toMatchObject({
      type: 'error',
      code: 'VALIDATION_ERROR',
    })

    const files = join(
      folder,
      'files.json',
    )
    const githubHas = ({ ...main }: Record<string, string>) => writeRecord({
      file: files,
      content: JSON.stringify({ main }),
    })
    const slower = {
      text: configurationText({ ciTimeoutMinutes: 90 }),
      before: shown,
    }

    for (const [
      main,
      reason,
    ] of [
        [
          { 'deslop.config.json': configurationText({ ciTimeoutMinutes: 45 }) },
          'is not the one in this project’s folder',
        ],
        [
          { 'deslop.config.json': slower.text },
          'GitHub already has deslop.config.json like this',
        ],
        [
          { 'README.md': 'shop' },
          'is not on the branch main of o/refused yet',
        ],
      ] as const) {
      githubHas(main)
      expect(await propose(slower)).toMatchObject({
        type: 'error',
        code: 'CONFLICT',
        error: expect.stringContaining(reason),
      })
    }

    expect(Object.keys(branches())).toEqual(['main'])
    expect(pullRequests()).toEqual([])
    expect(cards()).toEqual([])

    writeRecord({
      file: join(
        folder,
        '7.json',
      ),
      content: JSON.stringify({
        state: 'open',
        title: 'Mine',
        branch: 'othrys/deslop-config-mine',
        fork: 'stranger/refused',
      }),
    })
    expect((await read()).waiting).toBeUndefined()
  },
)

test(
  'the reviewer and a configuration that only this computer has are saved at once, unless somebody changed the file meanwhile',
  async () => {
    const titan = await othrys.titan()
    const {
      file,
      ask,
      read,
    } = await projectOnPage({
      titan,
      name: 'local',
    })
    const own = join(
      homedir(),
      '.deslop',
      'settings.json',
    )
    rmSync(
      own,
      { force: true },
    )
    const reviewer = JSON.stringify({ reviewer: 'codex' })
    const { configuration } = await ask({
      action: 'write',
      values: [
        'person',
        reviewer,
        'none',
      ],
    })
    expect((configuration as Ready).effective).toMatchObject({ reviewer: 'codex' })
    expect(jsonFile({ path: own })).toEqual({ reviewer: 'codex' })
    expect(await ask({
      action: 'write',
      values: [
        'person',
        JSON.stringify({ reviewer: 'claude' }),
        'none',
      ],
    })).toMatchObject({
      type: 'error',
      code: 'CONFLICT',
    })
    expect(jsonFile({ path: own })).toEqual({ reviewer: 'codex' })

    const onThisComputer = join(
      homedir(),
      '.deslop',
      'repos',
      'o--local',
      'config.json',
    )
    rmSync(file)
    mkdirSync(
      dirname(onThisComputer),
      { recursive: true },
    )
    writeFileSync(
      onThisComputer,
      configurationText(),
    )
    const active = (await read()).files.find(({ active }) => active)
    expect(active?.scope).toBe('machine')
    await ask({
      action: 'write',
      values: [
        'machine',
        configurationText({ ciTimeoutMinutes: 90 }),
        active!.sha256!,
      ],
    })
    expect(jsonFile({ path: onThisComputer })).toMatchObject({ ciTimeoutMinutes: 90 })
  },
)

test(
  'without GitHub the configuration still shows and the reviewer is saved, and the page hears that a waiting change is unknown',
  async () => {
    const titan = await othrys.titan()
    const {
      ask,
      read,
    } = await projectOnPage({
      titan,
      name: 'offline',
    })
    const person = (await read()).files.find(({ scope }) => scope === 'person')
    vi.stubEnv(
      'OTHRYS_GH',
      join(
        github,
        'no-such-program',
      ),
    )
    onTestFinished(() => {
      vi.unstubAllEnvs()
    })
    const configuration = await read()
    expect(configuration.waitingUnknown).toBe(true)
    expect(configuration.files.find(({ active }) => active)?.text).toBe(configurationText())
    expect(await ask({
      action: 'write',
      values: [
        'person',
        JSON.stringify({ reviewer: 'pi' }),
        person?.sha256 ?? 'none',
      ],
    })).toMatchObject({
      type: 'receipt',
      configuration: { effective: { reviewer: 'pi' } },
    })
  },
)

test(
  'the change goes to the repository of the project’s folder, and nothing is opened when no Titan could merge it',
  async () => {
    const titan = await othrys.titan()
    const {
      project,
      propose,
      shownHash,
      branches,
      pullRequests,
    } = await projectOnPage({
      titan,
      name: 'second',
    })
    const change = {
      text: configurationText({ ciTimeoutMinutes: 90 }),
      before: await shownHash(),
    }
    const edit = ({
      github: repositories,
      titans,
    }: {
      github: string[]
      titans: string[]
    }) => editSettings({
      change: ({ document }) => {
        Object.assign(
          document.projects[project]!,
          {
            github: repositories,
            titans,
          },
        )
      },
    })
    edit({
      github: ['o/second'],
      titans: [],
    })
    expect(await propose(change)).toMatchObject({
      type: 'error',
      error: expect.stringContaining('no Titan that could merge the change'),
    })
    expect(Object.keys(branches())).toEqual(['main'])

    edit({
      github: [
        'o/first',
        'o/second',
      ],
      titans: [titan.id],
    })
    const { waiting } = await propose(change)
    expect(waiting?.url).toBe('https://github.com/o/second/pull/901')
    expect(pullRequests()).toEqual(['901.json'])
  },
)
