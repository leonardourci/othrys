// Runs for: apps/server/projects, apps/web/src/chat, apps/web/src/projects
// Holds: `@` matches every typed word ignoring case, accents and spaces, offers other Titans, renders only the rows in reach and reaches the last by arrowing, and keeps its rows through unrelated changes; `/` marks the typed letters of a command; the model step shows its list at once when reopened, Reload changes only the rows that changed and keeps the list when it fails, and the step's trigger hint is an Othrys tooltip that a click hides; `@` offers project files, a typed path shows its folder's contents filtered as the name is typed without asking the server again, and the rows shown stay while the next folder loads instead of the parent folder's whole contents.
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { startOthrys, until, type Othrys, type Titan } from '../setup/othrys.ts'
import { loadTitan } from '#store/store.ts'
import { createProject } from '../setup/projects.ts'
import { openTitanAgentSetting } from '../setup/browser/agent-settings.ts'
import { nextFrames, openTitan } from '../setup/browser/page.ts'

let othrys: Othrys

beforeAll(async () => {
  othrys = await startOthrys()
})

const RELEASE_TASKS = 60

const composerOf = ({ page }: { page: Page }) => page.locator('[data-titan-workspace][data-active=true]').getByRole(
  'textbox',
  {
    name: 'Reply to Titan',
    exact: true,
  },
)

const mentionOptions = ({ page }: { page: Page }) => page.getByRole(
  'listbox',
  { name: 'Mention' },
).getByRole('option')

async function createTasks({ titan }: { titan: Titan }) {
  const releases = Array.from(
    { length: RELEASE_TASKS },
    (
      _,
      index,
    ) => ({
      op: 'task.create',
      key: `release-${index + 1}`,
      title: `Release note ${index + 1}`,
    }),
  )
  await titan.owner({
    args: [
      'apply',
      '--file',
      '-',
    ],
    input: JSON.stringify({
      version: 1,
      changes: [
        ...releases,
        {
          op: 'task.create',
          key: 'report',
          title: 'Ship the report for João Silva',
          brief: 'Collect the quarter numbers first',
        },
        {
          op: 'task.create',
          key: 'plants',
          title: 'Water the plants',
        },
      ],
    }),
  })
}

test(
  '@ matches every typed word ignoring case, accents and spaces, offers other Titans and reaches every row, and / marks the typed letters of a command',
  async () => {
    const titan = await othrys.titan()
    const other = await othrys.titan()
    await other.owner({
      args: [
        'titan',
        'set',
        '--name',
        'Atlas Prime',
      ],
    })
    await createTasks({ titan })
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
    })
    const composer = composerOf({ page })
    const options = mentionOptions({ page })
    const report = options.filter({ hasText: 'Ship the report for João Silva' })
    const nothingMatches = page.getByText(
      'Nothing in this Titan matches.',
      { exact: true },
    )

    for (const query of [
      '@joaosilva',
      '@SILVA joão',
      '@report silva',
      '@quarter numbers',
    ]) {
      await composer.fill('@jsr')
      await nothingMatches.waitFor()
      await composer.fill(query)
      await report.waitFor()
    }

    await composer.fill('@atlasprime')
    await options.filter({ hasText: 'Atlas Prime' }).filter({ hasText: 'Titan' })
      .waitFor()

    await composer.fill('@release note')
    await options.first().filter({ hasText: 'Release note' })
      .waitFor()
    expect(await options.count()).toBeLessThan(RELEASE_TASKS)

    await options.first().evaluate(row => {
      row.dataset.seen = 'kept'
    })
    await titan.owner({
      args: [
        'task',
        'rename',
        'plants',
        '--title',
        'Water the garden plants',
      ],
    })
    await page.locator('[data-titan-workspace][data-active=true]').getByText(
      'Water the garden plants',
      { exact: true },
    )
      .first()
      .waitFor()
    expect(await options.first().getAttribute('data-seen')).toBe('kept')

    for (let step = 1; step < RELEASE_TASKS; step++) {
      await composer.press('ArrowDown')
    }

    await until({
      what: 'the last release note selected',
      check: async () => await options.count() === RELEASE_TASKS
        && await options.last().getAttribute('aria-selected') === 'true',
    })

    await composer.fill('/addproj')
    const addProject = page.getByRole(
      'listbox',
      { name: 'Skills and commands' },
    ).getByRole('option')
      .filter({ hasText: '/add-project' })
    await until({
      what: 'only the command letters of /add-project marked',
      check: async () => (await addProject.locator('mark').allTextContents()).join('') === 'addproj',
    })
  },
)

test(
  'the model step shows its list at once when reopened, Reload changes only the rows that changed, and the trigger hint is an Othrys tooltip that a click hides',
  async () => {
    const titan = await othrys.titan()
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
    })
    const workspace = page.locator('[data-titan-workspace][data-active=true]')
    const providersList = page.getByRole(
      'listbox',
      { name: 'Providers' },
    )
    const settingsList = page.getByRole(
      'listbox',
      {
        name: 'Settings',
        exact: true,
      },
    )

    const openModelStep = async () => {
      await workspace.getByRole(
        'button',
        { name: /^(Model|Titan agent settings): / },
      ).click()
      await settingsList.or(providersList).waitFor()

      if (await settingsList.isVisible()) {
        await settingsList.getByRole(
          'button',
          { name: /^Model/ },
        ).click()
      }

      await providersList.waitFor()
    }

    await openModelStep()

    const openModels = async () => {
      await page.getByRole(
        'listbox',
        { name: 'Providers' },
      ).getByRole(
        'button',
        { name: 'Claude Code' },
      )
        .click()
      await page.getByRole(
        'listbox',
        { name: 'Claude Code accounts' },
      ).getByRole(
        'button',
        { name: 'claude:test' },
      )
        .click()
    }

    const models = page.getByRole(
      'listbox',
      { name: 'Models' },
    )
    const option = ({ name }: { name: string }) => models.getByRole(
      'option',
      {
        name,
        exact: true,
      },
    )
    await openModels()
    await option({ name: 'Claude Haiku 5.5' }).waitFor()
    const search = page.getByRole(
      'combobox',
      { name: 'Search models' },
    )
    await search.fill('5.5 haiku')
    await expect.poll(() => models.getByRole('option').count()).toBe(1)
    await option({ name: 'Claude Haiku 5.5' }).waitFor()
    await search.fill('')

    await page.getByRole(
      'button',
      { name: 'Back' },
    ).click()
    await page.getByRole(
      'button',
      { name: 'Back' },
    ).click()
    await page.evaluate(() => {
      new MutationObserver(() => {
        if (document.body.textContent.includes('Loading models…')) {
          document.body.dataset.loadingSeen = 'true'
        }
      }).observe(
        document.body,
        {
          subtree: true,
          childList: true,
          characterData: true,
        },
      )
    })
    await openModels()
    await option({ name: 'Claude Haiku 5.5' }).waitFor()
    expect(await page.locator('body').getAttribute('data-loading-seen')).toBeNull()

    await option({ name: 'Claude Sonnet 5.5' }).evaluate(row => {
      row.dataset.seen = 'kept'
    })
    const recorded = othrys.claude.models.list

    try {
      othrys.claude.models.list = [
        ...recorded.filter(model => model.value !== 'haiku'),
        {
          value: 'claude-lyra-1',
          displayName: 'Lyra',
          description: 'A model the harness started listing',
        },
      ]
      await page.getByRole(
        'button',
        { name: 'Reload models' },
      ).click()
      await option({ name: 'Claude Lyra 1' }).waitFor()
      await option({ name: 'Claude Haiku 5.5' }).waitFor({ state: 'detached' })
      expect(await option({ name: 'Claude Sonnet 5.5' }).getAttribute('data-seen')).toBe('kept')

      othrys.claude.models.failure = 'Claude Code could not list its models'
      await page.getByRole(
        'button',
        { name: 'Reload models' },
      ).click()
      await models.getByRole('alert').waitFor()
      expect(await option({ name: 'Claude Lyra 1' }).count()).toBe(1)
    } finally {
      othrys.claude.models.failure = undefined
      othrys.claude.models.list = recorded
    }

    const trigger = workspace.getByRole(
      'button',
      { name: /^(Model|Titan agent settings): / },
    )
    await trigger.click()
    await models.waitFor({ state: 'hidden' })
    await nextFrames({
      page,
      count: 2,
    })
    const hint = page.getByRole('tooltip')
    expect(await hint.count()).toBe(0)
    expect(await trigger.getAttribute('title')).toBe(null)
    await page.mouse.move(
      0,
      0,
    )
    await trigger.hover()
    await hint.waitFor()
    expect(await hint.innerText()).toMatch(/^(Model|Titan agent settings): /)
    expect(await trigger.getAttribute('aria-describedby')).toBe(await hint.getAttribute('id'))
    await trigger.click()
    await settingsList.or(providersList).waitFor()
  },
)

test(
  '@ offers project files, a typed path shows its folder\'s contents filtered as the name is typed, and the rows shown stay while the next folder loads',
  async () => {
    const titan = await othrys.titan()
    const path = await createProject({
      titan,
      landing: 'branch',
    })
    mkdirSync(join(
      path,
      'src',
    ))
    writeFileSync(
      join(
        path,
        'src',
        'report-builder.ts',
      ),
      'export {}\n',
    )
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
    })
    const listings: string[] = []
    page.on(
      'request',
      request => {
        if (new URL(request.url()).pathname.endsWith('/folders')) {
          listings.push(request.url())
        }
      },
    )
    const composer = composerOf({ page })
    const options = mentionOptions({ page })

    await composer.fill('@reportbuilder')
    await options.filter({ hasText: 'report-builder.ts' }).filter({ hasText: 'src/report-builder.ts' })
      .waitFor()

    await composer.fill(`@${path}/`)
    await options.filter({ hasText: 'README.md' }).waitFor()
    await options.filter({ hasText: /^src/ }).first()
      .waitFor()
    const asked = listings.length

    await composer.fill(`@${path}/R`)
    await options.filter({ hasText: /^src/ }).first()
      .waitFor({ state: 'detached' })
    await composer.fill(`@${path}/RE`)
    await options.filter({ hasText: 'README.md' }).waitFor()
    expect(listings.length).toBe(asked)

    await composer.fill(`@${path}/src`)
    await options.filter({ hasText: 'README.md' }).waitFor({ state: 'detached' })
    await page.evaluate(() => {
      new MutationObserver(() => {
        if (document.body.textContent.includes('README.md')) {
          document.body.dataset.parentListed = 'true'
        }
      }).observe(
        document.body,
        {
          subtree: true,
          childList: true,
          characterData: true,
        },
      )
    })
    await composer.fill(`@${path}/src/`)
    await options.filter({ hasText: 'report-builder.ts' }).waitFor()
    expect(await page.locator('body').getAttribute('data-parent-listed')).toBeNull()
  },
)

test(
  'Pi effort choices follow the selected model and name disabled thinking',
  async () => {
    const titan = await othrys.titan()
    await titan.owner({
      args: [
        'account',
        'set',
        'pi:picker',
        '--provider',
        'pi',
        '--folder',
        process.env.PI_CODING_AGENT_DIR!,
      ],
    })
    const socket = await titan.page()

    try {
      await socket.send({
        name: 'titan-agent',
        args: [
          JSON.stringify({
            harness: 'pi',
            account: 'pi:picker',
            model: 'fake/quick',
            effort: 'off',
          }),
        ],
      })
      const page = await openTitan({
        port: othrys.port(),
        titanId: titan.id,
      })
      await openTitanAgentSetting({
        page,
        name: 'Effort',
      })
      const effort = page.getByRole(
        'listbox',
        {
          name: 'Effort',
          exact: true,
        },
      )
      await effort.getByRole(
        'option',
        {
          name: 'No thinking',
          exact: true,
        },
      ).waitFor()
      expect(await effort.getByRole(
        'option',
        {
          name: 'No thinking',
          exact: true,
        },
      ).getAttribute('aria-selected')).toBe('true')
      expect(await page.getByRole(
        'listbox',
        { name: 'Effort' },
      ).getByRole('option')
        .allTextContents())
        .toEqual([
          'No thinking',
          'minimal',
          'low',
          'medium',
          'high',
        ])
      await page.getByRole(
        'option',
        {
          name: 'low',
          exact: true,
        },
      ).getByRole('button')
        .click()
      await until({
        what: 'Pi effort choice is saved',
        check: async () => loadTitan({ titanId: titan.id }).state.config?.titan.agent?.effort === 'low',
      })
      await socket.send({
        name: 'titan-agent',
        args: [
          JSON.stringify({
            harness: 'pi',
            account: 'pi:picker',
            model: 'fake/deep',
            effort: 'low',
          }),
        ],
      })
      await openTitanAgentSetting({
        page,
        name: 'Effort',
      })
      expect(await page.getByRole(
        'listbox',
        { name: 'Effort' },
      ).getByRole('option')
        .allTextContents())
        .toEqual([
          'No thinking',
          'low',
          'high',
          'xhigh',
          'max',
        ])
    } finally {
      socket.close()
    }
  },
)
