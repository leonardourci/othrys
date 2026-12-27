// Runs for: apps/server/connection/commands/deslop-configuration.ts, apps/server/deslop, apps/server/github/file-change.ts, apps/web/src/deslop, apps/web/src/poleis, apps/web/src/settings/json-changes.ts, apps/web/src/settings/json-field.tsx
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { Locator, Page } from 'playwright-core'
import { beforeAll, expect, onTestFinished, test } from 'vitest'
import { nextFrames, openTitan } from '../setup/browser/page.ts'
import { configurationText, configuredProject, fakeNpm, installDeslop, projectAtGithub } from '../setup/deslop-project.ts'
import { fakeGithubTools } from '../setup/github.ts'
import { startOthrys, until, type Othrys } from '../setup/othrys.ts'
import { createProject } from '../setup/projects.ts'

const github = join(
  process.env.TMPDIR!,
  'github',
)
const PHONE = {
  touch: true,
  viewport: {
    width: 390,
    height: 844,
  },
}
const SETTLING_FRAMES = 10
let othrys: Othrys

beforeAll(async () => {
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
  othrys = await startOthrys()
})

const openProject = async ({
  page,
  name,
}: {
  page: Page
  name: string
}) => {
  await page.goto(`http://127.0.0.1:${othrys.port()}/settings/poleis/`)
  await page.getByRole(
    'button',
    { name: `Open ${name}` },
  ).click()

  return page.getByRole(
    'dialog',
    { name },
  )
}

const fill = async ({
  field,
  value,
}: {
  field: Locator
  value: string
}) => {
  await field.fill(value)
  await field.blur()
}

test(
  'a configuration is changed as fields and as JSON, a mistake cannot be saved, and the change is shown as waiting to be merged',
  async () => {
    const titan = await othrys.titan()
    const { folder } = await configuredProject({
      titan,
      github,
      name: 'fields',
    })
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
    })
    onTestFinished(() => page.close())
    let project = await openProject({
      page,
      name: 'fields',
    })
    const button = ({ name }: { name: string | RegExp }) => project.getByRole(
      'button',
      { name },
    )
    const limit = () => project.getByRole(
      'textbox',
      { name: 'GitHub checks time limit' },
    )
    await fill({
      field: limit(),
      value: '-5',
    })
    await project.getByText('1 mistake, so nothing is saved').waitFor()
    expect(await button({ name: 'Open a pull request' }).isEnabled()).toBe(false)

    await fill({
      field: limit(),
      value: '90',
    })
    await project.getByText('1 change, not saved yet').waitFor()
    const kinds = project.getByRole(
      'list',
      { name: 'Kinds of change' },
    )
    const nameOfFirst = () => kinds.getByRole('listitem').first()
      .locator('b')
      .innerText()
    expect(await nameOfFirst()).toBe('docs')
    const grip = button({ name: /^Move code$/ })
    await grip.focus()

    const press = async ({ keys }: { keys: string[] }) => {
      for (const key of keys) {
        await page.keyboard.press(key)
        // KEEP: dnd-kit starts listening for the next key a moment after it took this one.
        await nextFrames({
          page,
          count: SETTLING_FRAMES,
        })
      }
    }

    await press({
      keys: [
        'Space',
        'ArrowUp',
        'Escape',
      ],
    })
    expect(await nameOfFirst()).toBe('docs')
    await press({
      keys: [
        'Space',
        'ArrowUp',
        'Space',
      ],
    })
    expect(await nameOfFirst()).toBe('code')
    expect(await grip.evaluate(element => element === document.activeElement)).toBe(true)

    await project.getByRole(
      'radio',
      { name: 'JSON' },
    ).click()
    const json = project.getByRole(
      'textbox',
      { name: 'fields configuration text' },
    )
    const typed = await json.inputValue()
    const shown = JSON.parse(typed) as {
      ciTimeoutMinutes: number
      kinds: { name: string }[]
    }
    expect(shown.ciTimeoutMinutes).toBe(90)
    expect(shown.kinds.map(({ name }) => name)).toEqual([
      'code',
      'docs',
    ])
    await json.fill(typed.replace(
      '"ciTimeoutMinutes": 90',
      '"ciTimeoutMinutes": 75',
    ))
    await project.getByRole(
      'radio',
      { name: 'Visual' },
    ).click()
    expect(await limit().inputValue()).toBe('75')
    await button({ name: 'Open a pull request' }).click()
    await project.getByText('Waiting to be merged').waitFor()
    const link = project.getByRole(
      'link',
      { name: '#901' },
    )
    expect(await link.getAttribute('href')).toBe('https://github.com/o/fields/pull/901')

    project = await openProject({
      page,
      name: 'fields',
    })
    await project.getByText('Waiting to be merged').waitFor()
    expect(await limit().inputValue()).toBe('75')
    expect(await nameOfFirst()).toBe('code')
    await fill({
      field: limit(),
      value: '80',
    })
    await button({ name: 'Add to #901' }).click()
    await project.getByText('1 change, not saved yet').waitFor({ state: 'hidden' })
    expect(await limit().inputValue()).toBe('80')
    const branches = JSON.parse(readFileSync(
      join(
        folder,
        'files.json',
      ),
      'utf8',
    )) as Record<string, Record<string, string>>
    const waiting = Object.entries(branches).filter(([name]) => name !== 'main')
    expect(waiting).toHaveLength(1)
    expect(JSON.parse(waiting[0]![1]['deslop.config.json']!)).toMatchObject({ ciTimeoutMinutes: 80 })
  },
)

test(
  'what was typed stays when the window closes and the file changes meanwhile, and Discard takes it back for good',
  async () => {
    const titan = await othrys.titan()
    const { project: name } = await configuredProject({
      titan,
      github,
      name: 'kept',
    })
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
    })
    onTestFinished(() => page.close())
    const project = await openProject({
      page,
      name,
    })
    const limit = project.getByRole(
      'textbox',
      { name: 'GitHub checks time limit' },
    )
    await fill({
      field: limit,
      value: '70',
    })
    await project.getByText('1 change, not saved yet').waitFor()
    await page.keyboard.press('Escape')
    await project.waitFor({ state: 'hidden' })

    const elsewhere = await titan.page()
    const text = configurationText({ agentTimeoutMinutes: 30 })
    const before = createHash('sha256').update(configurationText())
      .digest('hex')
    expect(await elsewhere.send({
      name: 'deslop-configuration',
      args: [
        'propose',
        name,
        text,
        before,
      ],
    })).toMatchObject({ type: 'receipt' })
    await page.getByRole(
      'button',
      { name: `Open ${name}` },
    ).click()
    await project.getByText('The file changed meanwhile, and yours is on top of it').waitFor()
    expect(await limit.inputValue()).toBe('70')

    await project.getByRole(
      'radio',
      { name: 'JSON' },
    ).click()
    const json = project.getByRole(
      'textbox',
      { name: `${name} configuration text` },
    )
    expect(JSON.parse(await json.inputValue())).toMatchObject({
      ciTimeoutMinutes: 70,
      agentTimeoutMinutes: 30,
    })
    await json.press('End')
    await json.pressSequentially(' ')
    await project.getByRole(
      'button',
      { name: 'Discard' },
    ).click()
    expect(await json.inputValue()).toBe(text)
    await json.press('End')
    await json.pressSequentially(' ')
    expect(await json.inputValue()).not.toContain('"ciTimeoutMinutes"')
  },
)

test(
  'a renamed command is renamed in its kinds, and an instruction that was added and removed leaves the kind as it was',
  async () => {
    const titan = await othrys.titan()
    const { project: name } = await configuredProject({
      titan,
      github,
      name: 'commands',
    })
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
    })
    onTestFinished(() => page.close())
    const project = await openProject({
      page,
      name,
    })
    await project.getByRole(
      'button',
      { name: /^docs/ },
    ).click()
    await project.getByRole(
      'button',
      { name: 'Add to Instructions of docs' },
    ).click()
    await page.getByRole(
      'option',
      { name: 'review-code' },
    ).click()
    await project.getByText('not saved yet').waitFor()
    await project.getByRole(
      'button',
      { name: 'Remove review-code' },
    ).click()
    await project.getByText('not saved yet').waitFor({ state: 'hidden' })

    await fill({
      field: project.getByRole(
        'textbox',
        { name: 'Name of tests' },
      ),
      value: 'unit',
    })
    await project.getByRole(
      'radio',
      { name: 'JSON' },
    ).click()
    const shown = JSON.parse(await project.getByRole(
      'textbox',
      { name: `${name} configuration text` },
    ).inputValue()) as {
      commands: Record<string, string>
      kinds: { commands: string[] }[]
    }
    expect(shown.commands).toEqual({ unit: 'npm test' })
    expect(shown.kinds.map(({ commands }) => commands)).toEqual([
      [],
      ['unit'],
    ])
  },
)

test(
  'on a phone a person adds a reviewer and its model, and an old deslop is said to be too old to change its configuration',
  async () => {
    const titan = await othrys.titan()
    await configuredProject({
      titan,
      github,
      name: 'reviewer',
    })
    const { path } = await configuredProject({
      titan,
      github,
      name: 'older',
    })
    installDeslop({
      path,
      script: 'printf \'Unknown or incomplete option: --json\\ncode: USAGE\\n\'; exit 1',
    })
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      ...PHONE,
    })
    onTestFinished(() => page.close())
    const project = await openProject({
      page,
      name: 'reviewer',
    })
    const own = project.getByRole(
      'region',
      { name: 'Yours' },
    )
    await own.getByRole(
      'button',
      { name: 'Add a reviewer' },
    ).click()
    await page.getByRole(
      'option',
      { name: 'codex' },
    ).click()
    const model = own.getByRole(
      'textbox',
      { name: 'Model of codex' },
    )
    const effort = own.getByRole(
      'textbox',
      { name: 'Effort of codex' },
    )
    await model.fill('gpt-6.1-terra')
    await model.press('Tab')
    await page.keyboard.type('high')
    expect(await effort.inputValue()).toBe('high')
    await model.fill('gpt-6.1-sol')
    const box = await effort.boundingBox()
    expect(box!.x + box!.width).toBeLessThan(PHONE.viewport.width)
    const saved = () => readFileSync(
      join(
        homedir(),
        '.deslop',
        'settings.json',
      ),
      'utf8',
    )
    await until({
      what: 'the reviewer and its model on disk',
      check: () => saved().includes('"effort": "high"'),
    })
    expect(await model.inputValue()).toBe('gpt-6.1-sol')
    await model.blur()
    await until({
      what: 'the model that was typed during the first save on disk',
      check: () => saved().includes('gpt-6.1-sol'),
    })
    await own.getByText('from ~/.deslop/settings.json').waitFor()
    expect(JSON.parse(saved())).toEqual({
      reviewer: 'codex',
      reviewerModels: {
        codex: {
          model: 'gpt-6.1-sol',
          effort: 'high',
        },
      },
    })
    await own.getByRole(
      'button',
      { name: 'Remove codex' },
    ).click()
    await until({
      what: 'the reviewer to be gone from the file',
      check: () => !('reviewer' in JSON.parse(saved())),
    })

    const older = await openProject({
      page,
      name: 'older',
    })
    await older.getByText('once the project has a newer deslop').waitFor()
  },
)

test(
  'a project without deslop is set up from what was found in it, and a failed installation keeps what was typed',
  async () => {
    const npm = fakeNpm()
    const titan = await othrys.titan()
    const { path } = await projectAtGithub({
      titan,
      name: 'fresh',
    })
    writeFileSync(
      join(
        path,
        'package.json',
      ),
      JSON.stringify({ scripts: { test: 'vitest run' } }),
    )
    const workflows = join(
      path,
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
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
    })
    onTestFinished(() => page.close())
    const project = await openProject({
      page,
      name: 'fresh',
    })
    const button = ({ name }: { name: string }) => project.getByRole(
      'button',
      { name },
    )
    await button({ name: 'Set up' }).click()
    const found = project.getByLabel('What deslop found')
    await found.waitFor()
    expect(await found.innerText()).toContain('npm run test')
    expect(await found.innerText()).toContain('package.json')
    expect(await found.innerText()).toContain('.github/workflows/ci.yml')
    expect(await found.innerText()).toContain('deslop.config.json, one line in package.json')

    await button({ name: 'Change something first' }).click()
    const limit = project.getByRole(
      'textbox',
      { name: 'GitHub checks time limit' },
    )
    await fill({
      field: limit,
      value: '90',
    })
    const checks = () => npm.calls().filter(call => call.includes('--check')).length
    await until({
      what: 'deslop to check the change',
      check: () => checks() > 0,
    })
    // KEEP: a page that checks again and again does so at least every second.
    await nextFrames({
      page,
      count: 120,
    })
    expect(checks()).toBe(1)
    await project.getByRole(
      'radio',
      { name: 'Only on this computer' },
    ).click()
    npm.goOffline({ only: 'install' })
    await button({ name: 'Save' }).click()
    await page.getByText('npm could not install deslop (ENOTFOUND)').filter({ visible: true })
      .first()
      .waitFor()
    expect(await limit.inputValue()).toBe('90')

    npm.goOnline()
    await button({ name: 'Save' }).click()
    await project.getByText('Review with deslop').waitFor()
    const saved = () => JSON.parse(readFileSync(
      join(
        homedir(),
        '.deslop',
        'repos',
        'o--fresh',
        'config.json',
      ),
      'utf8',
    )) as { ciTimeoutMinutes: number }
    expect(saved()).toMatchObject({ ciTimeoutMinutes: 90 })
    expect(await limit.inputValue()).toBe('90')

    await fill({
      field: limit,
      value: '45',
    })
    await button({ name: 'Save' }).click()
    await until({
      what: 'the later change on disk',
      check: () => saved().ciTimeoutMinutes === 45,
    })
  },
)

test(
  'an accepted set-up for the repository starts its task, and the window shows that task instead',
  async () => {
    fakeNpm()
    const titan = await othrys.titan()
    await createProject({
      titan,
      landing: 'pr',
      name: 'shared',
    })
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
    })
    onTestFinished(() => page.close())
    const project = await openProject({
      page,
      name: 'shared',
    })
    await project.getByRole(
      'button',
      { name: 'Set up' },
    ).click()
    await project.getByRole(
      'button',
      { name: 'Open a pull request' },
    ).click()
    await project.getByRole(
      'button',
      { name: 'Set up deslop 0.10.0' },
    ).waitFor()
    await until({
      what: 'the worker to read the accepted file',
      check: () => othrys.claude.sessions.some(({ received }) => received.some(text =>
        text.includes('Write exactly this as `deslop.config.json`'))),
    })
  },
)

test(
  'without a command to run the set-up says so and first offers to add one, and a broken file says that no review can start',
  async () => {
    fakeNpm()
    const titan = await othrys.titan()
    await createProject({
      titan,
      landing: 'pr',
      name: 'wordless',
    })
    await configuredProject({
      titan,
      github,
      name: 'broken',
      text: '{\n  "commands": {\n    "tests": "npm test"\n  }\n  "kinds": []\n}\n',
    })
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
    })
    onTestFinished(() => page.close())
    const wordless = await openProject({
      page,
      name: 'wordless',
    })
    await wordless.getByRole(
      'button',
      { name: 'Set up' },
    ).click()
    await wordless.getByText('deslop found no test or lint command here.').waitFor()
    expect(await wordless.getByLabel('What deslop found').innerText()).not.toContain('package.json')
    await wordless.getByRole(
      'button',
      { name: 'Add a command' },
    ).click()
    await wordless.getByRole(
      'list',
      { name: 'Commands' },
    ).waitFor({ state: 'attached' })
    await wordless.getByRole(
      'button',
      { name: 'Add a command' },
    ).click()
    await wordless.getByRole(
      'textbox',
      { name: 'What command 1 runs' },
    ).waitFor()

    const broken = await openProject({
      page,
      name: 'broken',
    })
    await broken.getByText('deslop.config.json cannot be read.').waitFor()
    await broken.getByText('1 mistake, so nothing is saved').waitFor()
  },
)
