// Runs for: apps/server/chat, apps/server/messages, apps/server/store, apps/server/titan
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { expect, test, vi } from 'vitest'
import { readCommand } from '#routine-helper/read-grant.ts'
import { recordContext } from '#titan/file-context.ts'
import { titanFiles, taskFiles } from '#store/file-home.ts'

test(
  'direct record reads quote file paths and leave the native logs unchanged',
  ({ onTestFinished }) => {
    const home = join(
      process.env.OTHRYS_HOME!,
      "records' $(touch OTHRYS_PWNED)",
    )
    vi.stubEnv(
      'OTHRYS_HOME',
      home,
    )
    onTestFinished(() => {
      vi.unstubAllEnvs()
    })
    const dir = titanFiles({
      home,
      titan: 'file-reads',
    })
    const task = taskFiles({
      home,
      titan: 'file-reads',
      task: 'task-one',
    })
    mkdirSync(
      task,
      { recursive: true },
    )
    const titanLog = join(
      dir,
      'titan.log',
    )
    const taskLog = join(
      task,
      'task.log',
    )
    const workerLog = join(
      task,
      'worker.log',
    )
    const transcript = join(
      process.env.TMPDIR!,
      'recorded-agent.jsonl',
    )
    const content = '{"n":1,"at":"2026-11-22T00:00:00Z","by":"owner","t":"config","id":"config"}\n{"partial":'
    writeFileSync(
      titanLog,
      content,
    )
    writeFileSync(
      taskLog,
      '{"n":1,"t":"created","id":"created"}\n',
    )
    writeFileSync(
      workerLog,
      'needs-you: Which account?\n',
    )
    writeFileSync(
      transcript,
      '{"type":"assistant","message":{"content":"Recorded reply"}}\n',
    )
    const command = readCommand({ path: titanLog })
    expect(execFileSync(
      'sh',
      [
        '-c',
        command,
      ],
      { encoding: 'utf8' },
    )).toBe(content)
    const range = command.replace(
      'cat -- ',
      "sed -n '1,1p' ",
    )
    expect(execFileSync(
      'sh',
      [
        '-c',
        range,
      ],
      { encoding: 'utf8' },
    )).toBe(content.split('\n')[0] + '\n')

    const quoted = command.slice('cat -- '.length)

    for (const [
      lineCount,
      expected,
    ] of [
        [
          '1',
          '{"partial":',
        ],
        [
          '+1',
          content,
        ],
      ]) {
      const tail = `tail -n ${lineCount} -- ${quoted}`
      expect(execFileSync(
        'sh',
        [
          '-c',
          tail,
        ],
        { encoding: 'utf8' },
      )).toBe(expected)
    }

    const grep = `grep -nF -m 1 -e '"t":"config"' -- ${quoted}`
    expect(execFileSync(
      'sh',
      [
        '-c',
        grep,
      ],
      { encoding: 'utf8' },
    )).toBe(`1:${content.split('\n')[0]}\n`)

    const matches = `grep -n -F -m 1 -o -e '"t":"config"' -- ${quoted}`
    expect(execFileSync(
      'sh',
      [
        '-c',
        matches,
      ],
      { encoding: 'utf8' },
    )).toBe('1:"t":"config"\n')

    expect(readFileSync(
      titanLog,
      'utf8',
    )).toBe(content)

    const context = recordContext({
      titanId: 'file-reads',
      task: 'task-one',
    })
    expect(context).toContain(taskLog)
    expect(context).toContain(workerLog)

    vi.stubEnv(
      'OTHRYS_HOME',
      relative(
        process.cwd(),
        home,
      ),
    )
    const generic = recordContext({ titanId: 'file-reads' })
    expect(generic).toContain(`${home}/projects/<project>/tasks/<task>/state.md`)
    expect(generic).toContain(`${home}/projects/ideas/tasks/<task>`)
  },
)
