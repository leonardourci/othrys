import { readFileSync } from 'node:fs'
import { searchSettings } from '#web-settings/entries.ts'
import { readSettings, saveSettings } from '#settings/store.ts'
import { editSettings } from './setup/settings-file.ts'
import { beforeAll, expect, test } from 'vitest'
import { startOthrys, until, type Titan, type Othrys } from './setup/othrys.ts'

let othrys: Othrys

beforeAll(async () => {
  othrys = await startOthrys()
})

const settings = async ({ titan }: { titan: Titan }) => (await titan.owner({
  args: [
    'settings',
    'show',
  ],
})).settings

const pageSettings = () => othrys.home().settings.settings

const chatWidth = async ({ titan }: { titan: Titan }) => {
  const { view } = await titan.owner({
    args: [
      'view',
      'show',
    ],
  })

  return view.titanWidth
}

test(
  'shared settings reach other Titans and their pages, saved 24-hour retention survives a restart, and a dragged chat width stays local',
  async () => {
    const first = await othrys.titan()
    const second = await othrys.titan()

    expect((await first.owner({
      args: [
        'settings',
        'schema',
      ],
    })).defaults).toMatchObject({
      doneAfterHours: 1,
      upgradeChannel: 'stable',
    })

    await first.owner({
      args: [
        'settings',
        'set',
        '--json',
        '{"theme":"dark","doneAfterHours":0}',
      ],
    })
    expect(await settings({ titan: second })).toMatchObject({
      theme: 'dark',
      doneAfterHours: 0,
    })
    await until({
      what: 'the page\'s settings row to hold the change',
      check: () => pageSettings()?.theme === 'dark' && pageSettings()?.doneAfterHours === 0,
    })
    const page = await second.page()
    expect(await page.send({
      name: 'settings',
      args: ['show'],
    })).toMatchObject({
      settings: {
        theme: 'dark',
        doneAfterHours: 0,
      },
    })
    page.close()

    const defaultWidth = await chatWidth({ titan: second })
    await first.owner({
      args: [
        'view',
        'set',
        '--json',
        '{"titanWidth":600}',
      ],
    })
    expect(await chatWidth({ titan: first })).toBe(600)
    expect(await chatWidth({ titan: second })).toBe(defaultWidth)

    await first.owner({
      args: [
        'settings',
        'set',
        '--json',
        '{"doneAfterHours":24}',
      ],
    })
    await othrys.restart()
    expect(await settings({ titan: second })).toMatchObject({
      theme: 'dark',
      doneAfterHours: 24,
    })
    await until({
      what: 'the page settings to show 24-hour retention after restart',
      check: () => pageSettings()?.doneAfterHours === 24,
    })
    expect(await chatWidth({ titan: first })).toBe(600)
  },
)

test(
  'settings refuse unknown keys and invalid values without saving, and a repeated event id saves once without undoing a newer edit',
  async () => {
    const titan = await othrys.titan()
    await titan.owner({
      args: [
        'settings',
        'set',
        '--json',
        '{"theme":"light"}',
      ],
    })
    const saved = await settings({ titan })

    for (const patch of [
      '{"nope":1}',
      '{"theme":"purple"}',
      '{"logDays":0}',
      '{"upgradeChannel":"beta"}',
      '{"keyboard":{"bindings":{}}}',
      '{"defaultColumnWidth":460}',
      '{"defaultColumnWidths":{"ideas":460}}',
    ]) {
      expect((await titan.ownerRefused({
        args: [
          'settings',
          'set',
          '--json',
          patch,
        ],
      })).code).toBe('VALIDATION_ERROR')
    }

    expect(await settings({ titan })).toEqual(saved)

    await titan.owner({
      args: [
        'settings',
        'set',
        '--json',
        '{"theme":"dark"}',
        '--event-id',
        'theme-once',
      ],
    })
    await titan.owner({
      args: [
        'settings',
        'set',
        '--json',
        '{"theme":"light"}',
      ],
    })
    const retried = await titan.owner({
      args: [
        'settings',
        'set',
        '--json',
        '{"theme":"dark"}',
        '--event-id',
        'theme-once',
      ],
    })
    expect(retried.event).toBe('none: duplicate')
    expect((await settings({ titan })).theme).toBe('light')
  },
)

test(
  'a settings change made against a stale revision is refused and saves nothing, and the current revision saves it',
  async () => {
    const titan = await othrys.titan()
    const shown = async () => await titan.owner({
      args: [
        'settings',
        'show',
      ],
    })
    const before = await shown()
    const stale = before.revision as number
    // Both values are valid themes; the change must differ from what an earlier test saved.
    const [
      changed,
      other,
    ] = before.settings.theme === 'dark' ? [
      'light',
      'dark',
    ] : [
      'dark',
      'light',
    ]
    await titan.owner({
      args: [
        'settings',
        'set',
        '--json',
        JSON.stringify({ theme: changed }),
      ],
    })
    const current = (await shown()).revision as number
    expect(current).toBeGreaterThan(stale)

    expect((await titan.ownerRefused({
      args: [
        'settings',
        'set',
        '--json',
        JSON.stringify({ theme: other }),
        '--if-revision',
        String(stale),
      ],
    })).code).toBe('REVISION_CONFLICT')
    expect((await shown()).settings.theme).toBe(changed)

    await titan.owner({
      args: [
        'settings',
        'set',
        '--json',
        JSON.stringify({ theme: other }),
        '--if-revision',
        String(current),
      ],
    })
    expect((await shown()).settings.theme).toBe(other)
  },
)

test(
  'hiding Titans is shared page state that a restart writes back into an older build\'s page row, and preserves their tasks and workers',
  async () => {
    const first = await othrys.titan()
    const second = await othrys.titan()
    const { worker } = await first.startTask({ key: 'kept' })
    const before = await until({
      what: 'the first turn to end',
      check: async () => {
        const shown = await first.owner({
          args: [
            'task',
            'show',
            'kept',
          ],
        })

        return shown.task.status === 'idle' && shown
      },
    })
    await first.owner({
      args: [
        'settings',
        'set',
        '--json',
        JSON.stringify({
          hiddenTitans: [
            first.id,
            second.id,
          ],
        }),
      ],
    })
    expect((await settings({ titan: second })).hiddenTitans).toEqual([
      first.id,
      second.id,
    ])
    await until({
      what: 'hidden Titan ids on the page',
      check: () => JSON.stringify(pageSettings()?.hiddenTitans) === JSON.stringify([
        first.id,
        second.id,
      ]),
    })
    expect(await first.owner({
      args: [
        'task',
        'show',
        'kept',
      ],
    })).toEqual(before)

    await first.owner({
      args: [
        'reply',
        'kept',
        '--text',
        'Continue while hidden',
      ],
    })
    await until({
      what: 'the hidden Titan worker receiving a reply',
      check: () => worker.received.some(text => text.includes('Continue while hidden')),
    })

    for (const hiddenTitans of [
      true,
      ['bad id'],
      [
        first.id,
        first.id,
      ],
    ]) {
      expect((await first.ownerRefused({
        args: [
          'settings',
          'set',
          '--json',
          JSON.stringify({ hiddenTitans }),
        ],
      })).code).toBe('VALIDATION_ERROR')
    }

    await othrys.restart()
    expect((await settings({ titan: first })).hiddenTitans).toEqual([
      first.id,
      second.id,
    ])
    await until({
      what: 'the restarted server to give the page\'s row the hidden Titan ids again',
      check: () => JSON.stringify(pageSettings()?.hiddenTitans) === JSON.stringify([
        first.id,
        second.id,
      ]),
    })
    await first.owner({
      args: [
        'settings',
        'set',
        '--json',
        '{"hiddenTitans":[]}',
      ],
    })
    expect((await settings({ titan: second })).hiddenTitans).toEqual([])
  },
)

test(
  'layout reset restores the widths of the chat and the project rows and keeps what a card shows',
  async () => {
    const titan = await othrys.titan()
    const task = await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--title',
        'Card with tool calls',
      ],
    })
    const { defaults } = await titan.owner({
      args: [
        'layout',
        'show',
      ],
    })
    await titan.owner({
      args: [
        'view',
        'set',
        '--json',
        JSON.stringify({
          titanWidth: defaults.titan + 44,
          rowsWidth: defaults.rows + 60,
          cardTraceOverrides: { [task.card.id]: { tools: true } },
        }),
      ],
    })
    expect(await titan.owner({
      args: [
        'layout',
        'show',
      ],
    })).toEqual(expect.objectContaining({
      widths: {
        titan: defaults.titan + 44,
        rows: defaults.rows + 60,
      },
    }))
    const reset = await titan.owner({
      args: [
        'layout',
        'reset',
        '--all',
      ],
    })
    expect(reset.titans).toContainEqual(expect.objectContaining({ titan: titan.id }))
    const { view } = await titan.owner({
      args: [
        'view',
        'show',
      ],
    })
    expect(view.titanWidth).toBe(defaults.titan)
    expect(view.rowsWidth).toBe(defaults.rows)
    expect(view.cardTraceOverrides[task.card.id]).toEqual({ tools: true })
  },
)

test(
  'concurrent settings saves keep the revision guard until their dependent write settles',
  async () => {
    await saveSettings({
      titanId: 'default',
      patch: { theme: 'dark' },
      meta: {
        at: new Date().toISOString(),
        actor: 'cli',
      },
    })
    const revision = readSettings().revision
    const entered = Promise.withResolvers<void>()
    const gate = Promise.withResolvers<void>()
    const first = saveSettings({
      titanId: 'default',
      patch: { theme: 'light' },
      meta: {
        id: 'concurrent-settings-a',
        at: new Date().toISOString(),
        actor: 'cli',
        ifRevision: revision,
      },
      beforeSave: () => {
        entered.resolve()

        return gate.promise
      },
    })

    try {
      const phase = await Promise.race([
        entered.promise.then(() => 'waiting'),
        first,
      ])
      expect(phase).toBe('waiting')
      expect(readSettings().settings.theme).toBe('dark')
      const second = saveSettings({
        titanId: 'default',
        patch: { theme: 'dark' },
        meta: {
          id: 'concurrent-settings-b',
          at: new Date().toISOString(),
          actor: 'cli',
          ifRevision: revision,
        },
      })
      gate.resolve()
      const results = await Promise.allSettled([
        first,
        second,
      ])
      expect(results[0]?.status).toBe('fulfilled')
      expect(results[1]).toMatchObject({
        status: 'rejected',
        reason: { code: 'REVISION_CONFLICT' },
      })
      expect(readSettings().settings.theme).toBe('light')
    } finally {
      gate.resolve()
      await Promise.allSettled([first])
    }
  },
)

test(
  'saved layout and hidden-Titan settings survive a restart unchanged',
  async () => {
    const titan = await othrys.titan()
    const before = await settings({ titan })
    await othrys.restart({
      whileStopped: () => editSettings({
        change: ({ document }) => {
          document.global.defaultTitanWidth = 612
          document.global.hiddenTitans = [titan.id]
        },
      }),
    })

    try {
      expect(await settings({ titan })).toMatchObject({
        defaultTitanWidth: 612,
        hiddenTitans: [titan.id],
      })
      await until({
        what: 'the page to retain persisted preference keys',
        check: () => {
          const saved = pageSettings()

          return saved?.defaultTitanWidth === 612 && saved?.hiddenTitans.includes(titan.id)
        },
      })
    } finally {
      await titan.owner({
        args: [
          'settings',
          'set',
          '--json',
          JSON.stringify({
            defaultTitanWidth: before.defaultTitanWidth,
            hiddenTitans: before.hiddenTitans,
          }),
        ],
      })
    }
  },
)

interface PageEntry {
  title?: string
  description?: string
  'x-page'?: {
    section: string
    order: number
  }
}

test(
  'the shipped schema gives every Settings page entry its words, a known section and its own place',
  () => {
    const schema = JSON.parse(readFileSync(
      new URL(
        '../settings.schema.json',
        import.meta.url,
      ),
      'utf8',
    ))
    const sections = new Set(schema['x-sections'].map(({ id }: { id: string }) => id))
    const entries = [
      schema.properties.global.properties,
      schema.properties.titans.additionalProperties.properties,
      schema.properties,
      schema['x-widgets'],
    ].flatMap(group => Object.entries<PageEntry>(group))
      .filter(([
        , entry,
      ]) => entry['x-page'])

    const ids = entries.map(([id]) => id)
    expect(ids).toEqual(expect.arrayContaining([
      'voice',
      'theme',
      'fontSize',
      'chatFontSize',
      'codeFontSize',
      'defaultTitanWidth',
      'resetWidths',
      'lastMessageOnCards',
      'focusMode',
      'toolDetails',
      'thinkingDetails',
      'doneAfterHours',
      'reviewMinutes',
      'models',
      'logs',
      'logDays',
      'logMaxMB',
      'allowedHosts',
      'version',
      'desktopRefreshOnUpgrade',
      'desktopUpdates',
      'desktopUpdateChannel',
      'desktopStopOnQuit',
      'upgradeChannel',
      'enterWhileWorking',
    ]))
    expect(new Set(ids).size).toBe(ids.length)

    const results = searchSettings({ query: '' })
    expect(results).toHaveLength(entries.length)
    const idsByOrder = new Map<number, string>()

    for (const [
      id,
      entry,
    ] of entries) {
      expect(entry.title).toBeTruthy()
      expect(entry.description).toBeTruthy()
      expect(sections.has(entry['x-page']?.section)).toBe(true)
      expect(results.find(match => match.entry.id === id)?.entry).toMatchObject({
        label: entry.title,
        description: entry.description,
        section: entry['x-page']?.section,
      })
      const order = entry['x-page']?.order
      expect(
        Number.isInteger(order),
        id,
      ).toBe(true)

      if (order !== undefined) {
        idsByOrder.set(
          order,
          id,
        )
      }
    }

    expect(idsByOrder.size).toBe(entries.length)
    const orders = [...idsByOrder.keys()].sort((
      left,
      right,
    ) => left - right)
    expect(results.map(({ entry }) => entry.id)).toEqual(orders.map(order => idsByOrder.get(order)))
  },
)

test(
  'Settings and the Oracle find controls by their descriptions, keywords and offered choices',
  () => {
    const labels = ({ query }: { query: string }) => searchSettings({ query })
      .map(({ entry }) => entry.label)

    expect(labels({ query: 'resize' })).toContain('Default chat width')
    expect(labels({ query: 'cohere' })).toContain('Voice input')

    for (const query of [
      'accounts',
      'dispatch',
      'routine helper',
      'routing',
      'levels',
      'orchestrator',
      'opus',
      'starting account',
      'homes',
      'choose',
      'rules',
      'candidates',
      'luna',
      'settings',
    ]) {
      expect(
        labels({ query }),
        query,
      ).toContain('Models')
    }

    expect(labels({ query: 'restore widths' })).toContain('Reset widths')
    expect(labels({ query: 'debugging' })).toEqual(expect.arrayContaining([
      'Logging',
      'Keep logs for',
      'Log size limit',
    ]))
    expect(labels({ query: 'debugging size limit' })).toEqual(['Log size limit'])
    expect(labels({ query: 'rechecks' })).toContain('Recheck interval')
    const folderMatches = labels({ query: 'folder' })
    expect(folderMatches).toContain('Models')
    expect(folderMatches).toContain('Poleis')
    expect(folderMatches).not.toContain('Logging')
    expect(searchSettings({ query: 'bigger interface' })).toMatchObject([
      {
        entry: { label: 'Interface text size' },
        terms: ['interface'],
      },
    ])
  },
)

test(
  'Logging offers Off, On and Detailed in order with lowercase values',
  () => {
    const logging = searchSettings({ query: 'detailed' }).find(({ entry }) => entry.label === 'Logging')

    expect(logging?.entry.options).toEqual([
      {
        value: 'off',
        label: 'Off',
      },
      {
        value: 'on',
        label: 'On',
      },
      {
        value: 'detailed',
        label: 'Detailed',
      },
    ])
  },
)

test(
  'both upgrade controls offer Stable before Canary with lowercase channel values',
  () => {
    const channels = searchSettings({ query: 'channel' })

    for (const label of [
      'Mac app update channel',
      'Upgrade channel',
    ]) {
      const match = channels.find(({ entry }) => entry.label === label)

      expect(match?.entry.options).toEqual([
        {
          value: 'stable',
          label: 'Stable',
        },
        {
          value: 'canary',
          label: 'Canary',
        },
      ])
    }
  },
)
