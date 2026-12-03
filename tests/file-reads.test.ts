import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test, vi } from 'vitest'
import { readGrant, readCommand } from '#routine-helper/read-grant.ts'
import { recordContext } from '#titan/file-context.ts'
import { titanFiles, taskFiles } from '#store/file-home.ts'

test(
  'a read grant allows reading, tailing and searching the supplied record and transcript files without repairing them or granting other tools',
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
    const paths = [
      titanLog,
      taskLog,
      workerLog,
      transcript,
    ]
    const command = readCommand({ path: titanLog })
    const allow = ({
      tool,
      input,
    }: {
      tool: string
      input: Record<string, unknown>
    }) => readGrant({
      paths,
      tool,
      input,
    }).behavior
    expect(allow({
      tool:'Bash',
      input:{ command },
    })).toBe('allow')
    expect(execFileSync(
      'sh',
      [
        '-c',
        command,
      ],
      { encoding: 'utf8' },
    )).toBe(content)
    expect(allow({
      tool:'Command',
      input:{ display: command },
    })).toBe('allow')
    expect(allow({
      tool:'Read',
      input:{
        file_path: taskLog,
        offset: 1,
        limit: 10,
      },
    })).toBe('allow')
    expect(allow({
      tool:'Read',
      input:{ file_path: transcript },
    })).toBe('allow')
    const range = command.replace(
      'cat -- ',
      "sed -n '1,1p' ",
    )
    expect(allow({
      tool:'Bash',
      input:{ command: range },
    })).toBe('allow')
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
      expect(allow({
        tool: 'Bash',
        input: { command: tail },
      })).toBe('allow')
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
    expect(allow({
      tool: 'Bash',
      input: { command: grep },
    })).toBe('allow')
    expect(execFileSync(
      'sh',
      [
        '-c',
        grep,
      ],
      { encoding: 'utf8' },
    )).toBe(`1:${content.split('\n')[0]}\n`)

    const matches = `grep -n -F -m 1 -o -e '"t":"config"' -- ${quoted}`
    expect(allow({
      tool: 'Bash',
      input: { command: matches },
    })).toBe('allow')
    expect(execFileSync(
      'sh',
      [
        '-c',
        matches,
      ],
      { encoding: 'utf8' },
    )).toBe('1:"t":"config"\n')

    for (const denied of [
      `tail -n 1 -- ${quoted} > /tmp/untrusted`,
      `tail -f -- ${quoted}`,
      `grep -r -e 'config' -- ${quoted}`,
      `grep -e 'config' -- ${quoted} /etc/passwd`,
      `grep -e 'config' -- ${quoted} | sh`,
      `grep -e 'config' -- ${quoted} > /tmp/untrusted`,
      `grep -e 'a' -e '' -- ${quoted}`,
      `grep -e 'a' -- ${quoted}; touch /tmp/untrusted`,
      'grep -e \'config\' -- \'/etc/passwd\'',
      command + '; touch /tmp/untrusted',
      command + ' > /tmp/untrusted',
      'othrys titan history',
      "sed -n '1,1p;w /tmp/untrusted' " + command.slice('cat -- '.length),
    ]) {
      expect(allow({
        tool:'Bash',
        input:{ command: denied },
      })).toBe('deny')
    }

    expect(allow({
      tool:'Read',
      input:{ file_path: '/etc/passwd' },
    })).toBe('deny')
    expect(allow({
      tool:'Write',
      input:{
        file_path: titanLog,
        content: '',
      },
    })).toBe('deny')
    expect(allow({
      tool:'Bash',
      input:{
        command: readCommand({
          path: join(
            dir,
            'snapshot.json',
          ),
        }),
      },
    })).toBe('deny')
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
  },
)
