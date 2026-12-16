import { execFileSync } from 'node:child_process'
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { expect, test } from 'vitest'
import { startOthrys } from './setup/othrys.ts'

const SCRIPT = join(
  import.meta.dirname,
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

test(
  'a started server creates documents/ with the header template',
  async () => {
    await startOthrys()
    const template = join(
      process.env.OTHRYS_HOME!,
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
  () => {
    const home = mkdtempSync(join(
      process.env.TMPDIR!,
      'documents-migration-',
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
      text: 'done: wrote ~/.othrys/research/prices-2026-12-02.md\n',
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

    const plan = migrate({ home })

    expect(plan).toContain(`prices-2026-12-02.md -> documents/prices-2026-12-02.md  task=${task}`)
    expect(plan).toContain('dry run')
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
    expect(readFileSync(
      moved,
      'utf8',
    )).toBe(`---
title: Shop: study prices
kind: research
titan: default
task: ${task}
project: Shop
date: 2026-12-02
---

# Prices
body
`)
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
  },
)
