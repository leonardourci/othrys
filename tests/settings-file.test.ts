import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeAll, expect, test } from 'vitest'
import { othrysHome } from '#store/paths.ts'
import { settingsChangesPath, settingsPath } from '#settings/file.ts'
import { schemaFile, schemaText } from '#settings/schema-file.ts'
import { DEFAULT_SETTINGS } from '#settings/settings.ts'
import { operation, parsed, startOthrys, until, type Othrys, type Titan } from './setup/othrys.ts'
import { appendOldCardProject, appendOldProject } from './setup/old-home.ts'
import { editSettings, savedSettings } from './setup/settings-file.ts'

let othrys: Othrys

beforeAll(async () => {
  othrys = await startOthrys()
})

const changeLines = (): unknown[] => readFileSync(
  settingsChangesPath(),
  'utf8',
).trim()
  .split('\n')
  .map(line => JSON.parse(line) as unknown)

const settings = async ({ titan }: { titan: Titan }) => (await titan.owner({
  args: [
    'settings',
    'show',
  ],
})).settings

test(
  'a hand edit of settings.json applies at once and is recorded, and an invalid one keeps the last valid settings until it is fixed',
  async () => {
    const titan = await othrys.titan()
    editSettings({
      change: ({ document }) => {
        document.global.theme = 'light'
        document.global.allowedHosts = ['mac.example.ts.net']
      },
    })
    expect(await settings({ titan })).toMatchObject({
      theme: 'light',
      allowedHosts: ['mac.example.ts.net'],
    })
    await until({
      what: 'the page to show the hand edit',
      check: () => othrys.home().settings.settings.theme === 'light',
    })
    expect(changeLines()).toContainEqual(expect.objectContaining({
      actor: 'file',
      key: 'global.theme',
      after: 'light',
    }))

    editSettings({
      change: ({ document }) => {
        document.global.theme = 'purple'
      },
    })
    const shown = await titan.owner({
      args: [
        'settings',
        'show',
      ],
    })
    expect(shown.settings.theme).toBe('light')
    expect(shown.issue).toContain('global')
    const refused = await titan.ownerRefused({
      args: [
        'settings',
        'set',
        '--json',
        '{"theme":"dark"}',
      ],
    })
    expect(refused.code).toBe('CONFLICT')
    expect(savedSettings().global.theme).toBe('purple')
    expect(parsed(await operation({
      env: process.env,
      args: [
        'setup',
        'check',
        '--titan',
        titan.id,
      ],
    })).missing).toContainEqual(expect.objectContaining({
      name: 'settings',
      missing: expect.stringContaining('global'),
    }))

    const repaired = savedSettings()
    writeFileSync(
      settingsPath(),
      '',
    )
    const truncated = await titan.owner({
      args: [
        'settings',
        'show',
      ],
    })
    expect(truncated.issue).toContain('not valid JSON')
    expect(truncated.settings.allowedHosts).toEqual(['mac.example.ts.net'])

    repaired.global.theme = 'dark'
    writeFileSync(
      settingsPath(),
      JSON.stringify(repaired),
    )
    expect(await settings({ titan })).toMatchObject({ theme: 'dark' })
  },
)

test(
  'each Titan keeps its own helper and recheck interval in settings.json',
  async () => {
    const first = await othrys.titan()
    const second = await othrys.titan()
    const before = (await settings({ titan: second })).reviewMinutes
    await first.owner({
      args: [
        'settings',
        'set',
        '--json',
        '{"reviewMinutes":45,"helper":"auto"}',
      ],
    })
    expect(await settings({ titan: first })).toMatchObject({
      reviewMinutes: 45,
      helper: 'auto',
    })
    expect(await settings({ titan: second })).toMatchObject({
      reviewMinutes: before,
      helper: 'off',
    })
    expect(savedSettings().titans[first.id]).toMatchObject({
      reviewMinutes: 45,
      helper: 'auto',
    })
    expect((await first.owner({
      args: [
        'titan',
        'show',
      ],
    })).settings).toMatchObject({ reviewMinutes: 45 })
    await until({
      what: 'the page to show the first Titan its own interval',
      check: () => othrys.home().settings.settings.titans[first.id]?.reviewMinutes === 45,
    })
    expect(changeLines()).toContainEqual(expect.objectContaining({
      key: `titans.${first.id}.reviewMinutes`,
      before,
      after: 45,
    }))
  },
)

test(
  'a Titan\'s name and icon and its projects with their merge rule live in settings.json',
  async () => {
    const titan = await othrys.titan()
    await titan.owner({
      args: [
        'titan',
        'set',
        '--name',
        'Renamed',
        '--icon',
        'rhea',
      ],
    })
    expect(savedSettings().titans[titan.id]).toMatchObject({
      name: 'Renamed',
      icon: 'rhea',
    })
    editSettings({
      change: ({ document }) => {
        document.titans[titan.id].name = 'Edited by hand'
      },
    })
    expect((await titan.owner({
      args: [
        'titan',
        'show',
      ],
    })).titan.name).toBe('Edited by hand')
    await until({
      what: 'the Titan list to show the hand-edited name',
      check: () => othrys.home().titans.find(row => row.id === titan.id)?.name === 'Edited by hand',
    })

    const folder = titan.folder({ name: 'app' })
    await titan.owner({
      args: [
        'project',
        'add',
        folder,
      ],
    })
    await titan.owner({
      args: [
        'project',
        'set',
        folder,
        '--merge',
        'titan',
      ],
    })
    expect(savedSettings().projects.app).toEqual({
      repo: folder,
      titans: [titan.id],
      merge: 'titan',
    })
    editSettings({
      change: ({ document }) => {
        document.projects.duplicate = document.projects.app
      },
    })
    const duplicate = await titan.owner({
      args: [
        'settings',
        'show',
      ],
    })
    expect(duplicate.issue).toContain('same folder')

    editSettings({
      change: ({ document }) => {
        delete document.projects.duplicate
        document.projects.app.landing = 'branch'
      },
    })
    expect((await titan.owner({
      args: [
        'project',
        'list',
      ],
    })).projects).toContainEqual(expect.objectContaining({
      path: folder,
      landing: 'branch',
      merge: 'titan',
    }))

    await titan.owner({
      args: [
        'project',
        'remove',
        folder,
      ],
    })
    expect(savedSettings().projects.app).toMatchObject({
      titans: [],
      landing: 'branch',
      merge: 'titan',
    })
    expect((await titan.owner({
      args: [
        'project',
        'list',
      ],
    })).projects).toContainEqual(expect.objectContaining({
      path: folder,
      state: 'detached',
    }))
  },
)

test(
  'dispatch rules and accounts live in settings.json',
  async () => {
    const titan = await othrys.titan()
    const { revision } = await titan.owner({
      args: [
        'rule',
        'show',
      ],
    })
    await titan.owner({
      args: [
        'rule',
        'apply',
        '--json',
        JSON.stringify({
          version: 1,
          expected: { revision },
          patch: {
            rules: {
              docs: {
                when: 'Use for docs work',
                candidates: [{ harness: 'claude' }],
              },
            },
          },
        }),
      ],
    })
    expect(savedSettings().dispatch.rules.docs).toEqual({
      when: 'Use for docs work',
      candidates: [{ harness: 'claude' }],
    })
    expect(Object.keys(savedSettings().accounts)).toContain('claude:test')
    editSettings({
      change: ({ document }) => {
        delete document.dispatch.rules.docs
      },
    })
    expect((await titan.owner({
      args: [
        'rule',
        'show',
      ],
    })).document.rules.docs).toBeUndefined()
  },
)

test(
  'a home from before settings.json moves into it once at startup and its old files go; a move that cannot check refuses to start and keeps them',
  async () => {
    const titan = await othrys.titan()
    const folder = titan.folder({ name: 'old-app' })
    await appendOldProject({
      titanId: titan.id,
      project: {
        path: folder,
        name: 'old-app',
        detached: false,
        landing: 'branch',
        merge: 'titan',
      },
    })
    await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--key',
        'old-card',
        '--title',
        'Old card',
      ],
    })
    await appendOldCardProject({
      titanId: titan.id,
      card: (await titan.task({ key: 'old-card' })).id,
      path: folder,
    })
    await titan.owner({
      args: [
        'view',
        'set',
        '--json',
        JSON.stringify({ workspace: { projectWidths: { [folder]: 411 } } }),
      ],
    })
    const home = othrysHome()
    const old = {
      settings: join(
        home,
        'settings',
        'events.jsonl',
      ),
      dispatch: join(
        home,
        'config',
        'dispatch-changes.jsonl',
      ),
    }

    const current = savedSettings()

    const writeOld = ({ theme }: { theme: string }) => {
      for (const path of Object.values(old)) {
        mkdirSync(
          join(
            path,
            '..',
          ),
          { recursive: true },
        )
      }

      writeFileSync(
        old.settings,
        `${JSON.stringify({
          v: 1,
          id: 'old-settings',
          at: new Date().toISOString(),
          actor: 'web',
          before: {},
          after: {
            theme,
            allowedHosts: ['mac.example.ts.net'],
            helper: 'off',
            reviewMinutes: 25,
          },
        })}\n`,
      )
      writeFileSync(
        old.dispatch,
        `${JSON.stringify({
          v: 1,
          id: 'old-dispatch',
          at: new Date().toISOString(),
          actor: 'web',
          document: {
            ...current.dispatch,
            rules: {
              review: {
                when: 'Use for reviews',
                candidates: [{ harness: 'codex' }],
              },
            },
            accounts: current.accounts,
          },
        })}\n`,
      )
      rmSync(
        settingsPath(),
        { force: true },
      )
    }

    await expect(othrys.restart({ whileStopped: () => writeOld({ theme: 'purple' }) })).rejects.toMatchObject({ code: 'MIGRATION_FAILED' })
    expect(existsSync(old.settings)).toBe(true)
    expect(existsSync(old.dispatch)).toBe(true)
    expect(existsSync(settingsPath())).toBe(false)

    writeFileSync(
      old.settings,
      '{"v":1,"after":',
    )
    await expect(othrys.start()).rejects.toMatchObject({ code: 'MIGRATION_FAILED' })
    expect(readFileSync(
      old.settings,
      'utf8',
    )).toBe('{"v":1,"after":')
    expect(existsSync(settingsPath())).toBe(false)

    writeFileSync(
      old.settings,
      '{"v":1,"after":[]}\n',
    )
    await expect(othrys.start()).rejects.toMatchObject({ code: 'MIGRATION_FAILED' })
    expect(existsSync(old.settings)).toBe(true)
    expect(existsSync(settingsPath())).toBe(false)

    writeOld({ theme: 'dark' })
    writeFileSync(
      settingsPath(),
      '{',
    )
    await expect(othrys.start()).rejects.toMatchObject({ code: 'MIGRATION_FAILED' })
    expect(existsSync(old.settings)).toBe(true)
    expect(existsSync(old.dispatch)).toBe(true)
    rmSync(settingsPath())
    await othrys.start()
    expect(existsSync(join(
      home,
      'settings',
    ))).toBe(false)
    expect(existsSync(join(
      home,
      'config',
    ))).toBe(false)
    const document = savedSettings()
    expect(document.global).toMatchObject({
      theme: 'dark',
      allowedHosts: ['mac.example.ts.net'],
    })
    expect(document.titans[titan.id]).toMatchObject({
      helper: 'off',
      reviewMinutes: 25,
    })
    expect(document.dispatch.rules.review).toEqual({
      when: 'Use for reviews',
      candidates: [{ harness: 'codex' }],
    })
    expect(Object.keys(document.accounts)).toContain('claude:test')
    expect(document.projects['old-app']).toEqual({
      repo: folder,
      titans: [titan.id],
      landing: 'branch',
      merge: 'titan',
    })
    expect((await titan.task({ key: 'old-card' })).project).toBe('old-app')
    expect((await titan.owner({
      args: [
        'view',
        'show',
      ],
    })).view.workspace.projectWidths).toMatchObject({ 'old-app': 411 })
    expect((await titan.owner({
      args: [
        'project',
        'list',
      ],
    })).projects).toContainEqual(expect.objectContaining({
      path: folder,
      merge: 'titan',
    }))
  },
)

test(
  'settings.schema.json describes every setting with its type, default and description, settings.json names it, and an edit the schema refuses is reported at its key',
  async () => {
    const titan = await othrys.titan()
    expect(readFileSync(
      schemaFile(),
      'utf8',
    )).toBe(schemaText())
    const schema = JSON.parse(schemaText()) as {
      properties: Record<string, { properties?: Record<string, Record<string, unknown>> }>
    }
    const global = schema.properties.global!.properties!

    for (const key of Object.keys(savedSettings().global)) {
      expect(
        global[key],
        key,
      ).toMatchObject({ description: expect.any(String) })
      expect(
        global[key]!.default,
        key,
      ).toEqual(DEFAULT_SETTINGS[key as keyof typeof DEFAULT_SETTINGS])
    }

    expect(savedSettings().$schema).toBe(schemaFile())
    expect((await titan.owner({
      args: [
        'settings',
        'schema',
      ],
    })).schema).toBe(schemaFile())

    editSettings({
      change: ({ document }) => {
        Object.assign(
          document.global,
          { logDays: 0 },
        )
      },
    })
    expect((await titan.owner({
      args: [
        'settings',
        'show',
      ],
    })).issue).toContain('global.logDays: takes at least 1')
    editSettings({
      change: ({ document }) => {
        document.global.logDays = 7
      },
    })
    expect((await titan.owner({
      args: [
        'settings',
        'show',
      ],
    })).issue).toBeUndefined()
  },
)
