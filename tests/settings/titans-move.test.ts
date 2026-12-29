// Runs for: apps/server/settings, apps/server/memory, apps/server/titan
// Holds: the one-time move that gives each Titan the folders, accounts and memory of the polis it stood in, what it keeps for the version before, and what a stop in the middle or a damaged file leaves behind.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { beforeEach, expect, test } from 'vitest'
import { memoryFiles, readMemory } from '#memory/files.ts'
import { BEFORE_TITANS_FILE } from '#memory/names.ts'
import { workerSection } from '#memory/worker-section.ts'
import { readSettingsFile, resetSettingsReadCache } from '#settings/file.ts'
import type { OldSettings } from '#settings/poleis-move.ts'
import { titanLimit } from '#titan/limit.ts'

const ACCOUNTS = {
  'claude:home': {
    provider: 'claude',
    folder: '~/.claude',
  },
  'claude:office': {
    provider: 'claude',
    folder: '~/.claude-office',
  },
} as const

let home = ''

const inHome = ({ path }: { path: string }) => join(
  home,
  path,
)

const folder = ({ name }: { name: string }) => {
  const path = inHome({ path: `folders/${name}` })
  mkdirSync(
    path,
    { recursive: true },
  )

  return path
}

const write = ({
  path,
  text,
}: {
  path: string
  text: string
}) => {
  mkdirSync(
    dirname(inHome({ path })),
    { recursive: true },
  )
  writeFileSync(
    inHome({ path }),
    text,
  )
}

const saveOld = ({ ...settings }: OldSettings) => write({
  path: 'settings.json',
  text: JSON.stringify({
    accounts: ACCOUNTS,
    ...settings,
  }),
})

const onDisk = () => JSON.parse(readFileSync(
  inHome({ path: 'settings.json' }),
  'utf8',
)) as OldSettings

const start = () => {
  resetSettingsReadCache()

  return readSettingsFile()
}

const twoPoleis = () => ({
  personal: {
    folders: [folder({ name: 'projects' })],
    accounts: ['claude:home'],
  },
  work: {
    folders: [folder({ name: 'client' })],
    accounts: ['claude:office'],
  },
})

beforeEach(() => {
  home = mkdtempSync(join(
    process.env.TMPDIR!,
    'titans-move-',
  ))
  process.env.OTHRYS_HOME = home
})

test(
  'one Titan per polis gets its folders, accounts and memory, word for word, and the version before still finds all it had',
  () => {
    const poleis = twoPoleis()
    const old: OldSettings = {
      poleis,
      titans: {
        one: { polis: 'personal' },
        two: { polis: 'work' },
      },
    }
    const officeText = '# Office\n\n- Made up: the *client* wants tea,  two spaces kept\n\n## Habits\n\n```sh\n# a comment, no heading\n```\n'
    saveOld(old)
    write({
      path: 'memory/poleis/work.md',
      text: officeText,
    })
    write({
      path: 'memory/archive/work.md',
      text: '# Archive\n\nAn old made-up line\n',
    })
    write({
      path: 'titans/two/memory.md',
      text: '# Two\n\n- Its own line\n',
    })

    const { document } = start()

    expect(document.titans.one).toMatchObject(poleis.personal)
    expect(document.titans.two).toMatchObject(poleis.work)
    expect(readMemory({ file: 'titans/two.md' })).toBe('# Two\n\n- Its own line\n\n## For my workers\n\nFrom memory/poleis/work.md\n\n### Office\n\n- Made up: the *client* wants tea,  two spaces kept\n\n#### Habits\n\n```sh\n# a comment, no heading\n```\n')
    expect(workerSection({ text: readMemory({ file: 'titans/two.md' }) })).toBe('## For my workers\n\nFrom memory/poleis/work.md\n\n### Office\n\n- Made up: the *client* wants tea,  two spaces kept\n\n#### Habits\n\n```sh\n# a comment, no heading\n```')
    expect(readMemory({ file: 'archive/titans/two.md' })).toContain('An old made-up line')
    expect(existsSync(inHome({ path: 'titans/one/memory.md' }))).toBe(false)

    expect(onDisk()).toMatchObject(old)
    expect(readFileSync(
      inHome({ path: 'memory/poleis/work.md' }),
      'utf8',
    )).toBe(officeText)
    expect(memoryFiles().map(({ file }) => file)).toEqual([
      'archive/titans/two.md',
      'titans/two.md',
    ])
    expect(JSON.parse(readFileSync(
      inHome({ path: BEFORE_TITANS_FILE }),
      'utf8',
    ))).toMatchObject({
      settings: old,
      memory: {
        'poleis/work.md': officeText,
        'titans/two.md': '# Two\n\n- Its own line\n',
      },
    })
  },
)

test(
  'several Titans of one polis each get all of it, and a project shared with it',
  () => {
    const poleis = twoPoleis()
    const shared = folder({ name: 'client/shared' })
    saveOld({
      poleis,
      titans: {
        one: { polis: 'personal' },
        two: { polis: 'personal' },
        three: { polis: 'work' },
      },
      projects: {
        shared: {
          repo: shared,
          titans: ['three'],
          poleis: [
            'personal',
            'work',
          ],
        },
      },
    })
    write({
      path: 'memory/poleis/personal.md',
      text: 'Made-up line\n',
    })
    write({
      path: 'memory/poleis/personal.hypnos.md',
      text: 'Made-up night rule\n',
    })
    write({
      path: 'titans/one/hypnos.md',
      text: 'An old Titan night rule\n',
    })

    const { titans } = start().document

    for (const id of [
      'one',
      'two',
    ]) {
      expect(titans[id]).toMatchObject({
        folders: [
          ...poleis.personal.folders,
          shared,
        ],
        accounts: ['claude:home'],
      })
      expect(readMemory({ file: `titans/${id}.md` })).toContain('Made-up line')
      expect(existsSync(inHome({ path: `titans/${id}/hypnos.md` }))).toBe(id === 'one')
      expect(existsSync(inHome({ path: `hypnos/${id}/rules.md` }))).toBe(false)
    }

    expect(readFileSync(
      inHome({ path: 'titans/one/hypnos.md' }),
      'utf8',
    )).toBe('An old Titan night rule\n')
    expect(memoryFiles().some(({ file }) => file.endsWith('/hypnos.md'))).toBe(false)
    expect(readFileSync(
      inHome({ path: 'memory/poleis/personal.hypnos.md' }),
      'utf8',
    )).toBe('Made-up night rule\n')
    expect(titans.three!.folders).toEqual(poleis.work.folders)
  },
)

test(
  'a polis without a Titan becomes one when it holds folders or a memory, and an empty one is left out',
  () => {
    const {
      personal,
      work,
    } = twoPoleis()
    saveOld({
      poleis: {
        personal,
        work,
        empty: {
          folders: [],
          accounts: ['claude:home'],
        },
        noted: {
          folders: [],
          accounts: ['claude:home'],
        },
      },
      titans: { work: { polis: 'personal' } },
    })
    write({
      path: 'memory/poleis/noted.md',
      text: 'Made-up line\n',
    })

    const { titans } = start().document

    expect(Object.keys(titans)).toEqual([
      'work',
      'work-2',
      'noted',
    ])
    expect(titans['work-2']).toMatchObject({
      name: 'Work',
      ...work,
    })
    expect(readMemory({ file: 'titans/noted.md' })).toContain('Made-up line')
    expect(titanLimit({
      titanId: 'work',
      folder: work.folders[0],
    }).foreign?.titans).toEqual(['Work'])
  },
)

test(
  'a Titan whose polis is missing starts nothing, as before, and one in a home without poleis keeps every account',
  () => {
    saveOld({
      poleis: twoPoleis(),
      titans: {
        one: { polis: 'personal' },
        two: {},
      },
    })
    expect(start().document.titans.two).toMatchObject({
      folders: [],
      accounts: [],
    })

    saveOld({ titans: { two: { polis: 'personal' } } })
    const { two } = start().document.titans
    expect(two).toMatchObject({ folders: [] })
    expect(two!.accounts).toBeUndefined()
  },
)

test(
  'a folder inside another Titan’s folder belongs to both of them, and the one around it only to its own',
  () => {
    const outer = folder({ name: 'projects' })
    const inner = folder({ name: 'projects/client' })
    saveOld({
      titans: {
        one: { folders: [outer] },
        two: { folders: [inner] },
      },
    })
    start()

    const foreign = ({
      titanId,
      folder,
    }: {
      titanId: string
      folder: string
    }) => titanLimit({
      titanId,
      folder,
    }).foreign?.titans

    expect(foreign({
      titanId: 'one',
      folder: inner,
    })).toBeUndefined()
    expect(foreign({
      titanId: 'two',
      folder: inner,
    })).toBeUndefined()
    expect(foreign({
      titanId: 'two',
      folder: outer,
    })).toEqual(['one'])
  },
)

test(
  'damaged settings are left as they are and move once they are right again',
  () => {
    const poleis = twoPoleis()
    const titans = { one: { polis: 'personal' } }

    for (const damaged of [
      '{ "poleis": ',
      JSON.stringify({
        poleis: { personal: { folders: 'not a list' } },
        titans,
      }),
    ]) {
      write({
        path: 'settings.json',
        text: damaged,
      })
      expect(start().issue).toBeDefined()
      expect(readFileSync(
        inHome({ path: 'settings.json' }),
        'utf8',
      )).toBe(damaged)
      expect(existsSync(inHome({ path: BEFORE_TITANS_FILE }))).toBe(false)
    }

    saveOld({
      poleis,
      titans,
    })
    expect(readSettingsFile().document.titans.one).toMatchObject(poleis.personal)
    expect(onDisk().titans!.one).toMatchObject(poleis.personal)
  },
)

test(
  'a second start changes nothing, and a start after a stop before the settings were saved adds no line twice',
  () => {
    const old: OldSettings = {
      poleis: twoPoleis(),
      titans: { one: { polis: 'personal' } },
    }
    saveOld(old)
    write({
      path: 'memory/poleis/personal.md',
      text: 'Made-up line\n',
    })
    start()
    const memory = readMemory({ file: 'titans/one.md' })
    const copy = readFileSync(
      inHome({ path: BEFORE_TITANS_FILE }),
      'utf8',
    )
    const settings = onDisk()

    start()
    expect(onDisk()).toEqual(settings)

    saveOld(old)
    start()
    expect(onDisk()).toEqual(settings)
    expect(readMemory({ file: 'titans/one.md' })).toBe(memory)
    expect(readFileSync(
      inHome({ path: BEFORE_TITANS_FILE }),
      'utf8',
    )).toBe(copy)
  },
)

test(
  'account orders and use lists from before 0.6 limit each Titan the same way',
  () => {
    const repo = folder({ name: 'client' })
    saveOld({
      dispatch: {
        workers: { claude: ['claude:home'] },
        projects: { [repo]: { claude: ['claude:office'] } },
      },
      titans: {
        one: { dispatch: { use: ['claude:home'] } },
        two: {},
      },
      projects: {
        client: {
          repo,
          titans: ['two'],
        },
      },
    })

    const { document } = start()

    expect(document.titans.one).toMatchObject({
      folders: [],
      accounts: ['claude:home'],
    })
    expect(document.titans.two).toMatchObject({
      folders: [repo],
      accounts: expect.arrayContaining([
        'claude:home',
        'claude:office',
      ]),
    })
    expect(onDisk().dispatch).toEqual({})
  },
)
