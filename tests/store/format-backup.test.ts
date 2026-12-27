// Runs for: apps/server/store, apps/server/app
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeAll, expect, onTestFinished, test } from 'vitest'
import { flushLogs } from '#diagnostics/diagnostics.ts'
import { loadTitan } from '#store/store.ts'
import { createTitanFiles } from '#store/file-home.ts'
import { backUpOldFormat, upgradeOldFormat } from '#store/format-backup.ts'
import { startOthrys, type Othrys } from '../setup/othrys.ts'
import { scratchHome } from '../setup/task-folder.ts'

const BACKUP = 'backups/before-format-2'
let othrys: Othrys

beforeAll(async () => {
  othrys = await startOthrys()
})

const read = ({
  home,
  path,
}: {
  home: string
  path: string
}) => readFileSync(
  join(
    home,
    path,
  ),
  'utf8',
)

const write = ({
  home,
  path,
  text,
}: {
  home: string
  path: string
  text: string
}) => {
  mkdirSync(
    join(
      home,
      path,
      '..',
    ),
    { recursive: true },
  )
  writeFileSync(
    join(
      home,
      path,
    ),
    text,
  )
}

function makeOld({ home }: { home: string }) {
  const settings = JSON.parse(read({
    home,
    path: 'settings.json',
  }))
  settings.global.upgradeChannel = 'development'
  write({
    home,
    path: 'settings.json',
    text: JSON.stringify(settings),
  })
  write({
    home,
    path: 'home-format.json',
    text: '{"version":1,"kept":"as it was"}',
  })
}

const logged = async ({
  home,
  operation,
}: {
  home: string
  operation: string
}) => {
  await flushLogs()

  return readdirSync(join(
    home,
    'logs',
  )).filter(name => name.endsWith('.jsonl'))
    .flatMap(name => read({
      home,
      path: `logs/${name}`,
    }).split('\n'))
    .filter(line => line.includes(`"operation":"${operation}"`))
    .map(line => JSON.parse(line))
}

// CI keeps the test homes, so what a test makes unreadable is readable again when it ends.
const makeUnreadable = ({ path }: { path: string }) => {
  chmodSync(
    path,
    0,
  )
  onTestFinished(() => chmodSync(
    path,
    0o600,
  ))
}

const dropCopy = ({ home }: { home: string }) => rmSync(
  join(
    home,
    'backups',
  ),
  {
    recursive: true,
    force: true,
  },
)

function oldHome() {
  const home = mkdtempSync(join(
    tmpdir(),
    'othrys-backup-',
  ))
  createTitanFiles({
    home,
    titan: 'a',
    entries: [
      {
        at: '2026-11-21T03:00:00.000Z',
        by: 'owner',
        t: 'config',
        id: 'titan-config',
        name: 'a',
      },
    ],
  })
  write({
    home,
    path: 'memory/titans/a.md',
    text: 'a notes\n',
  })

  return home
}

test(
  'when no copy can be saved, the server still starts and says so in the log and in the chat',
  async () => {
    const titan = await othrys.titan()
    const home = scratchHome()
    await othrys.restart({
      whileStopped: () => {
        makeOld({ home })
        dropCopy({ home })
        write({
          home,
          path: 'backups',
          text: 'a file where the folder should go',
        })
      },
    })

    expect(JSON.parse(read({
      home,
      path: 'home-format.json',
    }))).toEqual({ version: 2 })
    const notices = loadTitan({ titanId: titan.id }).state.titanMessages
      ?.filter(message => message.id === 'home-backup-failed')
    expect(notices).toHaveLength(1)
    expect(notices![0]!.text).toMatch(/could not save a copy.*(ENOTDIR|EEXIST).*no complete way back/s)
    const lines = await logged({
      home,
      operation: 'home.backup',
    })
    expect(lines).toHaveLength(1)
    expect(lines[0]).toMatchObject({
      level: 'warn',
      error: { code: expect.stringMatching(/^(ENOTDIR|EEXIST)$/) },
    })
  },
)

test(
  'the first start on a format 1 home saves its data before changing it, and later starts leave the copy alone',
  async () => {
    const titan = await othrys.titan()
    const home = scratchHome()
    const log = `titans/${titan.id}/titan.log`
    const before: Record<string, string> = {}
    await othrys.restart({
      whileStopped: () => {
        makeOld({ home })
        dropCopy({ home })
        write({
          home,
          path: 'memory/owner.md',
          text: 'what I like\n',
        })
        write({
          home,
          path: 'documents/plan.md',
          text: 'a plan\n',
        })
        write({
          home,
          path: 'copies/shop-1/unfinished.txt',
          text: 'work in a repository copy\n',
        })
        write({
          home,
          path: `titans/${titan.id}/oracle.db`,
          text: 'an index that can be made again',
        })

        for (const path of [
          'home-format.json',
          'settings.json',
          'memory/owner.md',
          'documents/plan.md',
          log,
        ]) {
          before[path] = read({
            home,
            path,
          })
        }

        write({
          home,
          path: `${BACKUP}.unfinished/settings.json`,
          text: 'half of a copy that a power cut ended',
        })
      },
    })

    expect(read({
      home,
      path: 'settings.json',
    })).not.toBe(before['settings.json'])

    const saved = () => Object.fromEntries(Object.keys(before).map(path => [
      path,
      read({
        home,
        path: `${BACKUP}/${path}`,
      }),
    ]))
    expect(saved()).toEqual(before)
    const names = readdirSync(join(
      home,
      BACKUP,
    ))
    expect(names).toContain('ABOUT-THIS-COPY.md')

    for (const left of [
      'copies',
      'logs',
      'backups',
      'token',
    ]) {
      expect(names).not.toContain(left)
    }

    expect(existsSync(join(
      home,
      BACKUP,
      `titans/${titan.id}/oracle.db`,
    ))).toBe(false)
    expect(readdirSync(join(
      home,
      'backups',
    ))).toEqual(['before-format-2'])

    await othrys.restart()
    await othrys.restart({
      whileStopped: () => {
        makeOld({ home })
        write({
          home,
          path: 'memory/owner.md',
          text: 'changed since the copy\n',
        })
      },
    })
    expect(saved()).toEqual(before)
  },
)

test(
  'files that Finder leaves, a dead link, a pipe and an unreadable file never cost the whole copy, and what is missing stands in the log',
  async () => {
    const titan = await othrys.titan()
    const home = scratchHome()
    const agent = `titans/${titan.id}/agent`
    const log = `titans/${titan.id}/titan.log`
    let before = ''
    await othrys.restart({
      whileStopped: () => {
        makeOld({ home })
        dropCopy({ home })

        for (const path of [
          '.DS_Store',
          'titans/.DS_Store',
          'titans/._default',
          'documents/.DS_Store',
          `${agent}/secret`,
          `${agent}/other-secret`,
          `${agent}/beside.txt`,
        ]) {
          write({
            home,
            path,
            text: path,
          })
        }

        symlinkSync(
          '/nowhere',
          join(
            home,
            'documents/gone.md',
          ),
        )
        execFileSync(
          'mkfifo',
          [
            join(
              home,
              agent,
              'pipe',
            ),
          ],
        )

        for (const name of [
          'secret',
          'other-secret',
        ]) {
          makeUnreadable({
            path: join(
              home,
              agent,
              name,
            ),
          })
        }

        before = read({
          home,
          path: log,
        })
      },
    })

    for (const [
      path,
      text,
    ] of [
        [
          log,
          before,
        ],
        [
          '.DS_Store',
          '.DS_Store',
        ],
        [
          'titans/.DS_Store',
          'titans/.DS_Store',
        ],
        [
          `${agent}/beside.txt`,
          `${agent}/beside.txt`,
        ],
      ] as const) {
      expect(read({
        home,
        path: `${BACKUP}/${path}`,
      })).toBe(text)
    }

    expect(lstatSync(join(
      home,
      BACKUP,
      'documents/gone.md',
    )).isSymbolicLink()).toBe(true)
    expect(existsSync(join(
      home,
      BACKUP,
      agent,
      'secret',
    ))).toBe(false)
    const skipped = await logged({
      home,
      operation: 'home.backup-skipped',
    })
    expect(skipped.map(line => line.name)).toEqual(expect.arrayContaining([
      `${agent}/secret`,
      `${agent}/other-secret`,
    ]))
  },
)

test(
  'folders kept elsewhere behind a link are saved with what is in them, and stay as they are',
  () => {
    const home = oldHome()
    const elsewhere = mkdtempSync(join(
      tmpdir(),
      'othrys-elsewhere-',
    ))
    write({
      home,
      path: 'titans/a/oracle.db',
      text: 'an index',
    })

    for (const name of [
      'titans',
      'memory',
    ]) {
      renameSync(
        join(
          home,
          name,
        ),
        join(
          elsewhere,
          name,
        ),
      )
      symlinkSync(
        join(
          elsewhere,
          name,
        ),
        join(
          home,
          name,
        ),
      )
    }

    write({
      home,
      path: 'memory/secret.md',
      text: 'cannot be read',
    })
    makeUnreadable({
      path: join(
        elsewhere,
        'memory/secret.md',
      ),
    })
    expect(backUpOldFormat({ home })).toEqual({ skipped: ['memory/secret.md'] })

    for (const name of [
      'titans',
      'memory',
    ]) {
      expect(lstatSync(join(
        home,
        BACKUP,
        name,
      )).isDirectory()).toBe(true)
    }

    expect(read({
      home,
      path: `${BACKUP}/memory/titans/a.md`,
    })).toBe('a notes\n')
    expect(existsSync(join(
      home,
      BACKUP,
      'titans/a/oracle.db',
    ))).toBe(false)
    expect(read({
      home: elsewhere,
      path: 'titans/a/oracle.db',
    })).toBe('an index')
  },
)

test(
  'a start whose migration fails leaves no copy behind, so the next one saves what was added meanwhile',
  () => {
    const home = oldHome()
    const project = join(
      home,
      'projects/linked',
    )
    write({
      home,
      path: 'memory/projects/linked.md',
      text: 'project notes\n',
    })
    mkdirSync(join(
      home,
      'projects',
    ))
    symlinkSync(
      tmpdir(),
      project,
    )
    expect(() => upgradeOldFormat({ home })).toThrow(/not a file-store directory/)
    expect(readdirSync(join(
      home,
      'backups',
    ))).toEqual([])

    rmSync(project)
    write({
      home,
      path: 'memory/owner.md',
      text: 'added with the old version\n',
    })
    expect(upgradeOldFormat({ home })).toEqual({ skipped: [] })
    expect(read({
      home,
      path: `${BACKUP}/memory/owner.md`,
    })).toBe('added with the old version\n')
  },
)

test(
  'a home without data gets no copy',
  () => {
    const home = mkdtempSync(join(
      tmpdir(),
      'othrys-backup-new-',
    ))
    expect(upgradeOldFormat({ home })).toEqual({ skipped: [] })
    expect(readdirSync(home)).toEqual([])
  },
)
