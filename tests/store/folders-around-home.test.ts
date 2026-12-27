// Runs for: apps/server/store, apps/server/documents
// Holds: Othrys keeps its home private and never changes the mode of a folder that belongs to the person.
import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, onTestFinished, test } from 'vitest'
import { CLI, until } from '../setup/othrys.ts'

const OPEN_TO_READ = 0o755
const PRIVATE = 0o700

const modeOf = ({ path }: { path: string }) => statSync(path).mode & 0o777

function scratchIn({ folder }: { folder: string }) {
  const scratch = mkdtempSync(join(
    folder,
    'othrys-around-home-',
  ))
  onTestFinished(() => rmSync(
    scratch,
    {
      recursive: true,
      force: true,
    },
  ))

  return scratch
}

async function startIn({ home }: { home: string }) {
  const server = spawn(
    process.execPath,
    [
      CLI,
      'serve',
      '--port',
      '0',
    ],
    {
      env: {
        ...process.env,
        OTHRYS_HOME: home,
      },
      stdio: 'ignore',
    },
  )
  const ended = once(
    server,
    'exit',
  )
  onTestFinished(async () => {
    server.kill('SIGTERM')
    await ended
  })
  const info = join(
    home,
    'server.json',
  )
  await until({
    what: 'Othrys to answer',
    check: async () => {
      if (server.exitCode !== null) {
        throw new Error(`Othrys ended with ${server.exitCode}`)
      }

      if (!existsSync(info)) {
        return false
      }

      const { port } = JSON.parse(readFileSync(
        info,
        'utf8',
      )) as { port: number }
      const health = await fetch(`http://127.0.0.1:${port}/health`).catch(() => undefined)

      return health?.ok
    },
  })
}

test(
  'a folder above the home that others may read stays readable, and so does a folder linked into the home',
  async () => {
    const person = scratchIn({ folder: tmpdir() })
    chmodSync(
      person,
      OPEN_TO_READ,
    )
    const home = join(
      person,
      'home',
    )
    const documents = join(
      person,
      'my-documents',
    )

    for (const path of [
      home,
      documents,
    ]) {
      mkdirSync(path)
      chmodSync(
        path,
        OPEN_TO_READ,
      )
    }

    symlinkSync(
      documents,
      join(
        home,
        'documents',
      ),
    )
    await startIn({ home })
    await until({
      what: 'Othrys to use the linked folder',
      check: () => existsSync(join(
        documents,
        'TEMPLATE.md',
      )),
    })
    expect(modeOf({ path: person })).toBe(OPEN_TO_READ)
    expect(modeOf({ path: documents })).toBe(OPEN_TO_READ)
    expect(modeOf({ path: home })).toBe(PRIVATE)
  },
)

test(
  'a home that is itself a link leads to a folder that Othrys keeps private',
  async () => {
    const person = scratchIn({ folder: tmpdir() })
    const elsewhere = join(
      person,
      'elsewhere',
    )
    mkdirSync(elsewhere)
    chmodSync(
      elsewhere,
      OPEN_TO_READ,
    )
    const home = join(
      person,
      'home',
    )
    symlinkSync(
      elsewhere,
      home,
    )
    await startIn({ home })
    expect(modeOf({ path: elsewhere })).toBe(PRIVATE)
  },
)

test(
  'Othrys starts in a folder of root whose mode it may not change',
  async () => {
    const home = scratchIn({ folder: '/tmp' })
    const before = modeOf({ path: '/tmp' })
    await startIn({ home })
    expect(modeOf({ path: '/tmp' })).toBe(before)
    expect(modeOf({ path: home })).toBe(PRIVATE)
  },
)

test(
  'missing folders above the home get the usual mode of the person, and the home stays private',
  async () => {
    const person = scratchIn({ folder: tmpdir() })
    const usual = join(
      person,
      'made-by-the-person',
    )
    mkdirSync(usual)
    const above = join(
      person,
      'above',
    )
    const parent = join(
      above,
      'parent',
    )
    const home = join(
      parent,
      'home',
    )
    await startIn({ home })
    expect(modeOf({ path: above })).toBe(modeOf({ path: usual }))
    expect(modeOf({ path: parent })).toBe(modeOf({ path: usual }))
    expect(modeOf({ path: home })).toBe(PRIVATE)
  },
)

test(
  'a durable folder outside a missing home is created without creating the home or hanging',
  () => {
    const person = scratchIn({ folder: tmpdir() })
    const homeSide = join(
      person,
      'home-side',
    )
    mkdirSync(homeSide)
    const homeParent = join(
      homeSide,
      'missing-home-parent',
    )
    const outside = join(
      person,
      'outside',
      'drawing',
    )
    const child = spawnSync(
      process.execPath,
      [
        '--conditions=source',
        '--input-type=module',
        '-e',
        'import { privateDir } from "./apps/server/store/storage.ts"; privateDir({ dir: process.argv[1], durable: true })',
        outside,
      ],
      {
        env: {
          ...process.env,
          OTHRYS_HOME: join(
            homeParent,
            'home',
          ),
        },
        timeout: 5000,
        encoding: 'utf8',
      },
    )
    expect(
      child.error,
      child.stderr,
    ).toBeUndefined()
    expect(
      child.status,
      child.stderr,
    ).toBe(0)
    expect(existsSync(homeParent)).toBe(false)
    expect(modeOf({ path: outside })).toBe(PRIVATE)
  },
)
