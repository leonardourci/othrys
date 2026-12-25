// Runs for: apps/server/documents
import { execFileSync } from 'node:child_process'
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync, renameSync, symlinkSync, utimesSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'
import { beforeAll, expect, test } from 'vitest'
import { parse } from 'yaml'
import { startOthrys, type Othrys } from '../setup/othrys.ts'

const SCRIPT = join(
  import.meta.dirname,
  '..',
  '..',
  'scripts',
  'migrations',
  'research-to-documents.ts',
)

const migrate = ({
  home,
  args = [],
}: {
  home: string
  args?: string[]
}) => execFileSync(
  process.execPath,
  [
    '--conditions=source',
    SCRIPT,
    ...args,
  ],
  {
    env: {
      ...process.env,
      OTHRYS_HOME: home,
    },
    encoding: 'utf8',
  },
)

const write = ({
  path,
  text,
}: {
  path: string
  text: string
}) => {
  mkdirSync(
    dirname(path),
    { recursive: true },
  )
  writeFileSync(
    path,
    text,
  )
}

let othrys: Othrys

beforeAll(async () => {
  othrys = await startOthrys()
})

test(
  'a started server removes the packed pages kept for more than 30 days',
  async () => {
    const kept = ({ name }: { name: string }) => join(
      process.env.OTHRYS_HOME!,
      'runtime',
      'document-pages',
      name,
    )

    for (const name of [
      'old.html',
      'recent.html',
    ]) {
      write({
        path: kept({ name }),
        text: '<p>Packed</p>',
      })
    }

    const longAgo = new Date('2026-01-05T10:00:00Z')
    utimesSync(
      kept({ name: 'old.html' }),
      longAgo,
      longAgo,
    )

    await othrys.restart()
    await expect.poll(() => existsSync(kept({ name: 'old.html' }))).toBe(false)
    expect(existsSync(kept({ name: 'recent.html' }))).toBe(true)
  },
)

test(
  'a started server creates documents/ with the header template',
  () => {
    const home = process.env.OTHRYS_HOME

    if (!home) {
      throw new Error('Expected a scratch OTHRYS_HOME')
    }

    const template = join(
      home,
      'documents',
      'TEMPLATE.md',
    )
    const text = readFileSync(
      template,
      'utf8',
    )

    for (const field of [
      'title:',
      'kind:',
      'titan:',
      'task:',
      'project:',
      'date:',
    ]) {
      expect(text).toContain(`\n${field}`)
    }
  },
)

test(
  'the research move plans first, then moves each file under a header from the task that mentions it and leaves a symlink',
  ({ onTestFinished }) => {
    const home = mkdtempSync(join(
      tmpdir(),
      'documents-migration-',
    ))
    onTestFinished(() => rmSync(
      home,
      {
        recursive: true,
        force: true,
      },
    ))
    const task = 'task-aaaa'
    const tasks = join(
      home,
      'projects',
      'shop',
      'tasks',
      task,
    )
    write({
      path: join(
        tasks,
        'task.log',
      ),
      text: `${JSON.stringify({
        at: '2026-12-01T00:00:00.000Z',
        event: {
          titanId: 'default',
          taskId: task,
          data: {
            title: 'Shop: study prices',
            project: 'Shop',
          },
        },
      })}\n`,
    })
    write({
      path: join(
        tasks,
        'worker.log',
      ),
      text: `link: ${pathToFileURL(home).href}/research/shop%20guide.md Shop guide\ndone: wrote ~/.othrys/research/prices-2026-12-02.md\n`,
    })
    write({
      path: join(
        home,
        'research',
        'shop guide.md',
      ),
      text: '# Shop guide\n',
    })
    write({
      path: join(
        home,
        'research',
        'prices-2026-12-02.md',
      ),
      text: '# Prices\nbody\n',
    })
    write({
      path: join(
        home,
        'research',
        'orphan-design.md',
      ),
      text: '---\ntitle: kept\n---\nbody\n',
    })
    write({
      path: join(
        home,
        'research',
        'bench',
        'data.json',
      ),
      text: '{}',
    })

    const research = join(
      home,
      'research',
    )
    const documents = join(
      home,
      'documents',
    )
    const idea = join(
      home,
      'titans',
      'atlas',
      'ideas',
      'task-bbbb',
    )
    write({
      path: join(
        idea,
        'task.log',
      ),
      text: JSON.stringify({
        at: '2026-11-01T00:00:00.000Z',
        event: {
          titanId: 'atlas',
          taskId: 'task-bbbb',
          data: { title: 'Review research/prices-2026-12-02.md and "research/notes.md"' },
        },
      }),
    })
    write({
      path: join(
        idea,
        'worker.log',
      ),
      text: 'done: research/prices-2026-12-02.md.bak and research/other.md.bak\n',
    })
    write({
      path: join(
        research,
        'notes.md',
      ),
      text: '---\nA horizontal rule starts this note.\n',
    })
    write({
      path: join(
        research,
        'other.md',
      ),
      text: 'No author\n',
    })
    const windowsHeader = '---\r\ntitle: kept\r\n---\r\nBody\r\n'
    const emptyHeader = '---\n---\nBody\n'
    write({
      path: join(
        research,
        'empty.md',
      ),
      text: emptyHeader,
    })
    write({
      path: join(
        research,
        'windows.md',
      ),
      text: windowsHeader,
    })
    write({
      path: join(
        research,
        'folder.md',
        'file',
      ),
      text: 'nested',
    })
    write({
      path: join(
        research,
        'TEMPLATE.md',
      ),
      text: 'old template',
    })
    write({
      path: join(
        research,
        'raw.txt',
      ),
      text: 'unchanged',
    })
    const plan = migrate({ home })

    expect(plan).toContain(`prices-2026-12-02.md -> documents/prices-2026-12-02.md  task=${task}`)
    expect(plan).toContain('dry run')
    expect(plan).toContain('skip  TEMPLATE.md')
    expect(readFileSync(
      join(
        research,
        'prices-2026-12-02.md',
      ),
      'utf8',
    )).toBe('# Prices\nbody\n')
    expect(existsSync(join(
      home,
      'documents',
    ))).toBe(false)

    migrate({
      home,
      args: ['--apply'],
    })

    const moved = join(
      home,
      'documents',
      'prices-2026-12-02.md',
    )
    const [
      opening,
      header,
      body,
    ] = readFileSync(
      moved,
      'utf8',
    ).split('---\n')
    expect(opening).toBe('')
    expect(parse(header)).toEqual({
      title: 'Shop: study prices',
      kind: 'research',
      titan: 'default',
      task,
      project: 'Shop',
      date: '2026-12-02',
    })
    expect(body).toBe('\n# Prices\nbody\n')
    const guide = readFileSync(
      join(
        documents,
        'shop guide.md',
      ),
      'utf8',
    )
    expect(parse(guide.split('---\n')[1])).toMatchObject({
      task,
      titan: 'default',
    })
    expect(readFileSync(
      join(
        home,
        'documents',
        'orphan-design.md',
      ),
      'utf8',
    )).toBe('---\ntitle: kept\n---\nbody\n')
    expect(existsSync(join(
      home,
      'documents',
      'bench',
      'data.json',
    ))).toBe(true)

    expect(readFileSync(
      join(
        documents,
        'windows.md',
      ),
      'utf8',
    )).toBe(windowsHeader)
    expect(readFileSync(
      join(
        documents,
        'empty.md',
      ),
      'utf8',
    )).toBe(emptyHeader)
    expect(readFileSync(
      join(
        documents,
        'folder.md',
        'file',
      ),
      'utf8',
    )).toBe('nested')
    const notes = readFileSync(
      join(
        documents,
        'notes.md',
      ),
      'utf8',
    )
    const notesHeader = parse(notes.split('---\n')[1])
    expect(notesHeader).toMatchObject({
      titan: 'atlas',
      task: 'task-bbbb',
      kind: 'notes',
    })
    expect(notesHeader).not.toHaveProperty('project')
    const orphan = readFileSync(
      join(
        documents,
        'other.md',
      ),
      'utf8',
    )
    expect(parse(orphan.split('---\n')[1])).toMatchObject({
      titan: '',
      task: '',
    })
    expect(readFileSync(
      join(
        research,
        'TEMPLATE.md',
      ),
      'utf8',
    )).toBe('old template')
    const template = join(
      documents,
      'TEMPLATE.md',
    )
    expect(readFileSync(
      template,
      'utf8',
    )).toContain('titan:')
    write({
      path: template,
      text: 'custom template',
    })
    expect(readFileSync(
      join(
        documents,
        'raw.txt',
      ),
      'utf8',
    )).toBe('unchanged')
    write({
      path: join(
        research,
        'collision.md',
      ),
      text: 'original',
    })
    write({
      path: join(
        documents,
        'collision.md',
      ),
      text: 'destination',
    })
    const old = join(
      home,
      'research',
      'prices-2026-12-02.md',
    )
    expect(lstatSync(old).isSymbolicLink()).toBe(true)
    expect(readFileSync(
      old,
      'utf8',
    )).toBe(readFileSync(
      moved,
      'utf8',
    ))
    expect(migrate({
      home,
      args: ['--apply'],
    })).toContain('already a symlink')
    expect(readFileSync(
      template,
      'utf8',
    )).toBe('custom template')
    expect(readFileSync(
      join(
        research,
        'collision.md',
      ),
      'utf8',
    )).toBe('original')
    expect(readFileSync(
      join(
        documents,
        'collision.md',
      ),
      'utf8',
    )).toBe('destination')
  },
)

test(
  'a path in another project does not credit its task, and a symlinked documents/ or research/ folder is refused before any file moves',
  ({ onTestFinished }) => {
    const home = mkdtempSync(join(
      tmpdir(),
      'documents-scope-',
    ))
    onTestFinished(() => rmSync(
      home,
      {
        recursive: true,
        force: true,
      },
    ))
    const tasks = join(
      home,
      'projects',
      'shop',
      'tasks',
      'task-other',
    )
    write({
      path: join(
        tasks,
        'task.log',
      ),
      text: `${JSON.stringify({
        at: '2026-12-01T00:00:00.000Z',
        event: {
          titanId: 'default',
          taskId: 'task-other',
          data: { title: 'Other' },
        },
      })}\n`,
    })
    write({
      path: join(
        tasks,
        'worker.log',
      ),
      text: `note: read /elsewhere/repo/research/notes.md and /backup${home}/research/notes.md\n`,
    })
    write({
      path: join(
        home,
        'research',
        'notes.md',
      ),
      text: 'body\n',
    })

    expect(migrate({ home })).toContain('task=none found')

    const linked = join(
      home,
      'linked',
    )
    mkdirSync(linked)
    const documents = join(
      home,
      'documents',
    )
    symlinkSync(
      linked,
      documents,
    )
    expect(() => migrate({
      home,
      args: ['--apply'],
    })).toThrow('documents is a symlink')
    expect(readdirSync(linked)).toEqual([])
    expect(readFileSync(
      join(
        home,
        'research',
        'notes.md',
      ),
      'utf8',
    )).toBe('body\n')
    rmSync(documents)
    renameSync(
      join(
        home,
        'research',
      ),
      join(
        linked,
        'real',
      ),
    )
    symlinkSync(
      join(
        linked,
        'real',
      ),
      join(
        home,
        'research',
      ),
    )

    expect(() => migrate({
      home,
      args: ['--apply'],
    })).toThrow('research is a symlink')
    expect(readFileSync(
      join(
        linked,
        'real',
        'notes.md',
      ),
      'utf8',
    )).toBe('body\n')
    renameSync(
      join(
        linked,
        'real',
      ),
      join(
        linked,
        'renamed',
      ),
    )
    expect(() => migrate({
      home,
      args: ['--apply'],
    })).toThrow('research is a symlink')
    expect(existsSync(documents)).toBe(false)
  },
)
