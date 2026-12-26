// Runs for: apps/server/accounts, apps/server/agents, apps/server/github, apps/server/messages, apps/server/projects, apps/server/workers
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeAll, expect, test, vi } from 'vitest'
import { runFile, runProcess } from '#app/run-process.ts'
import { createFileIndex } from '#projects/file-index.ts'
import { githubApi } from '#github/api.ts'
import { FAKE_GH } from '../setup/github.ts'
import { startOthrys, until, type Othrys, type Titan } from '../setup/othrys.ts'
import { createProject } from '../setup/projects.ts'
import { quietNativeWatch } from '../setup/watch.ts'

let othrys: Othrys

beforeAll(async () => {
  process.env.OTHRYS_GH = FAKE_GH
  othrys = await startOthrys()
})

const fakeTool = ({
  name,
  tool = 'git',
  output = 'README.md\0',
}: {
  name: string
  tool?: string
  output?: string
}) => {
  const folder = join(
    process.env.TMPDIR!,
    name,
  )
  mkdirSync(folder)
  const command = join(
    folder,
    tool,
  )
  const release = join(
    folder,
    'release',
  )
  const calls = join(
    folder,
    'calls',
  )
  const ended = join(
    folder,
    'ended',
  )
  writeFileSync(
    command,
    `#!${process.execPath}
const fs = require('node:fs');
process.on('SIGTERM', () => {});
const folder = ${JSON.stringify(folder)};
fs.appendFileSync(${JSON.stringify(calls)}, process.argv.slice(2).join(' ') + '\\n');
fs.writeFileSync(folder + '/' + process.pid + '.started', '');
if (process.argv.includes('fail') && !fs.existsSync(${JSON.stringify(release)})) process.exit(7);
process.on('exit', () => fs.writeFileSync(${JSON.stringify(ended)}, ''));
const end = Date.now() + 10000;
const wait = setInterval(() => {
  if (fs.existsSync(${JSON.stringify(release)})) {
    clearInterval(wait);
    process.stdout.write(${JSON.stringify(output)});
  } else if (Date.now() >= end) {
    clearInterval(wait);
    process.exit(2);
  }
}, 10);
`,
    { mode: 0o755 },
  )

  return {
    folder,
    command,
    release,
    calls,
    stuck: () => !existsSync(ended) && readdirSync(folder).some(file => {
      if (!file.endsWith('.started')) {
        return false
      }

      try {
        process.kill(
          Number(file.slice(
            0,
            -'.started'.length,
          )),
          0,
        )

        return true
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ESRCH') {
          return false
        }

        throw error
      }
    }),
  }
}

async function sendsAck({
  titan,
  page,
  task,
  label,
  agent,
  stuck,
}: {
  titan: Titan
  page: Awaited<ReturnType<Titan['page']>>
  task: string
  label: string
  stuck(): boolean
  agent: Awaited<ReturnType<Titan['startTask']>>['worker']
}) {
  expect(await page.send({
    name: 'titan',
    args: [
      'send',
      '--text=Keep talking',
      '--event-id',
      `${label}-titan`,
    ],
  })).toMatchObject({ state: 'queued' })
  expect(await page.send({
    name: 'task',
    args: [
      'send',
      task,
      '--text=Keep working',
      '--harness',
      'claude',
      '--event-id',
      `${label}-worker`,
    ],
  })).toMatchObject({
    state: 'queued',
    reply: `${label}-worker`,
  })
  const owner = await titan.agent({ titan: true })
  await until({
    what: 'both agents to receive their messages',
    check: () => agent.received.some(text => text.includes('Keep working'))
      && owner.received.some(text => text.includes('Keep talking')),
  })
  expect(stuck()).toBe(true)
}

test(
  'slow git leaves Titan and worker send acknowledgements and unrelated page requests responsive',
  async () => {
    const titan = await othrys.titan()
    await createProject({
      titan,
      landing: 'branch',
    })
    const { worker: agent } = await titan.startTask({ key: 'ack-worker' })
    const worker = await titan.task({ key: 'ack-worker' })
    const fake = fakeTool({ name: 'responsive' })
    const originalPath = process.env.PATH
    const page = await titan.page()
    process.env.PATH = `${fake.folder}:${originalPath}`
    let finished = false
    const listing = page.send({
      name: 'files',
      args: [],
    }).finally(() => finished = true)

    try {
      await until({
        what: 'git starts its blocked listing',
        check: () => existsSync(fake.calls),
      })
      await sendsAck({
        titan,
        page,
        task: worker.id,
        label: 'git',
        agent,
        stuck: fake.stuck,
      })
      const health = await fetch(`http://127.0.0.1:${othrys.port()}/health`)
      expect(health.ok).toBe(true)
      expect(finished).toBe(false)
    } finally {
      writeFileSync(
        fake.release,
        '',
      )
      process.env.PATH = originalPath

      try {
        await listing
      } finally {
        page.close()
      }
    }
  },
)

test(
  'file search retries a failed Git listing without a project change',
  async () => {
    const fake = fakeTool({ name: 'file-list-retry' })
    const root = join(
      fake.folder,
      'project',
    )
    mkdirSync(root)
    const originalPath = process.env.PATH
    quietNativeWatch({ root })
    const index = createFileIndex()
    const read = () => index.projectFiles({ roots: [root] })
    const executable = readFileSync(fake.command)
    process.env.PATH = `${fake.folder}:${originalPath}`

    try {
      writeFileSync(
        fake.command,
        '#!/bin/sh\nexit 7\n',
      )
      expect(await read()).toEqual([
        {
          path: root,
          files: [],
        },
      ])
      writeFileSync(
        fake.command,
        executable,
      )
      writeFileSync(
        fake.release,
        '',
      )
      expect(await read()).toEqual([
        {
          path: root,
          files: ['README.md'],
        },
      ])
    } finally {
      process.env.PATH = originalPath
      index.close()
    }
  },
)

test(
  'Git, GitHub and ps share one child limit across both process APIs',
  async () => {
    const fake = fakeTool({ name: 'capped' })
    const commands = [
      'git',
      'gh',
      'ps',
    ].map(tool => join(
      fake.folder,
      tool,
    ))
    const executable = readFileSync(fake.command)

    for (const command of commands.slice(1)) {
      writeFileSync(
        command,
        executable,
        { mode: 0o755 },
      )
    }

    const pending = commands.concat(commands).map(
      (
        command,
        index,
      ) => index % 2
        ? runFile({
          command,
          args: [String(index)],
          options: {},
        })
        : runProcess({
          command,
          args: [String(index)],
        }),
    )

    try {
      await until({
        what: 'four child processes start',
        check: () => readdirSync(fake.folder).filter(file => file.endsWith('.started')).length >= 4,
      })
      const { stdout } = await promisify(execFile)(
        'ps',
        [
          '-axo',
          'ppid=,command=',
        ],
      )
      const children = stdout.split('\n').filter(line =>
        Number(line.trim().split(
          /\s+/,
          1,
        )[0]) === process.pid && line.includes(`${fake.folder}/`))
      expect(children).toHaveLength(4)
    } finally {
      writeFileSync(
        fake.release,
        '',
      )
      await Promise.all(pending)
    }

    expect(readFileSync(
      fake.calls,
      'utf8',
    ).trim()
      .split('\n')).toHaveLength(6)
  },
)

test(
  'observational reads share in-flight work and expire, but not across executables or folders; commands without a cache run separately',
  async () => {
    const fake = fakeTool({ name: 'cached' })
    const request = {
      command: fake.command,
      args: ['read'],
      options: {},
      cacheMs: 1000,
    }
    const first = runFile(request)
    const second = runFile(request)
    writeFileSync(
      fake.release,
      '',
    )
    await Promise.all([
      first,
      second,
    ])
    await runFile(request)
    expect(readFileSync(
      fake.calls,
      'utf8',
    ).trim()
      .split('\n')).toHaveLength(1)
    const now = performance.now()
    const clock = vi.spyOn(
      performance,
      'now',
    ).mockReturnValue(now + 1001)

    try {
      await runFile(request)
    } finally {
      clock.mockRestore()
    }

    await Promise.all([
      runFile({
        ...request,
        cacheMs: undefined,
      }),
      runFile({
        ...request,
        cacheMs: undefined,
      }),
    ])
    expect(readFileSync(
      fake.calls,
      'utf8',
    ).trim()
      .split('\n')).toHaveLength(4)

    const other = fakeTool({ name: 'cached-other-path' })
    writeFileSync(
      other.release,
      '',
    )
    const byPath = {
      ...request,
      command: 'git',
    }
    const originalPath = process.env.PATH
    const pathClock = vi.spyOn(
      performance,
      'now',
    ).mockReturnValue(performance.now())

    try {
      process.env.PATH = `${fake.folder}:${originalPath}`
      await runFile(byPath)
      process.env.PATH = `${other.folder}:${originalPath}`
      await runFile(byPath)
      expect(readFileSync(
        other.calls,
        'utf8',
      )).toBe('read\n')
      await runFile({
        ...byPath,
        options: { cwd: other.folder },
      })
      expect(readFileSync(
        other.calls,
        'utf8',
      )).toBe('read\nread\n')
    } finally {
      process.env.PATH = originalPath
      pathClock.mockRestore()
    }
  },
)

test(
  'cached reads capture the working directory when none is specified',
  async () => {
    const first = fakeTool({ name: 'cwd-first' })
    const second = fakeTool({ name: 'cwd-second' })
    const cwd = vi.spyOn(
      process,
      'cwd',
    ).mockReturnValue(first.folder)
    const request = {
      command: process.execPath,
      args: [
        '-p',
        'require("node:fs").realpathSync(process.cwd())',
      ],
      options: {},
      cacheMs: 1000,
    }

    try {
      const firstResult = await runFile(request)
      cwd.mockReturnValue(second.folder)
      const secondResult = await runFile(request)
      expect(firstResult.stdout.trim()).toBe(realpathSync(first.folder))
      expect(secondResult.stdout.trim()).toBe(realpathSync(second.folder))
    } finally {
      cwd.mockRestore()
    }
  },
)

test(
  'GitHub API reads share a request while identical explicit writes run separately',
  async () => {
    const fake = fakeTool({
      name: 'api-requests',
      tool: 'gh',
      output: 'HTTP/2.0 200 OK\r\n\r\n{}',
    })
    const original = process.env.OTHRYS_GH
    process.env.OTHRYS_GH = fake.command
    const endpoint = '/repos/coalescing-test/pulls/1'
    const read = { args: [endpoint] }
    const write = {
      args: [
        'POST',
        endpoint,
      ],
    }
    const pending = Promise.all([
      githubApi(read),
      githubApi(read),
      githubApi(write),
      githubApi(write),
    ])

    try {
      await until({
        what: 'the held API requests to start',
        check: () => existsSync(fake.calls),
      })
      writeFileSync(
        fake.release,
        '',
      )
      expect(await pending).toEqual([
        {},
        {},
        {},
        {},
      ])
      const calls = readFileSync(
        fake.calls,
        'utf8',
      ).trim()
        .split('\n')
        .filter(line => line.includes(endpoint))
      expect(calls.filter(line => line.includes('--method POST'))).toHaveLength(2)
      expect(calls.filter(line => !line.includes('--method POST'))).toHaveLength(1)
    } finally {
      writeFileSync(
        fake.release,
        '',
      )

      if (original === undefined) {
        delete process.env.OTHRYS_GH
      } else {
        process.env.OTHRYS_GH = original
      }

      await pending.catch(() => {})
    }
  },
)

test(
  'a GitHub answer over 1 MB arrives whole',
  async () => {
    const answer = { text: 'x'.repeat(1_500_000) }
    const fake = fakeTool({
      name: 'large-answer',
      tool: 'gh',
      output: `HTTP/2.0 200 OK\r\n\r\n${JSON.stringify(answer)}`,
    })
    writeFileSync(
      fake.release,
      '',
    )
    vi.stubEnv(
      'OTHRYS_GH',
      fake.command,
    )

    try {
      expect(await githubApi({ args: ['/repos/large-answer/actions/runs'] })).toEqual(answer)
    } finally {
      vi.unstubAllEnvs()
    }
  },
)

test(
  'failed reads retry and timed-out children release all slots even when they ignore SIGTERM',
  async () => {
    const fake = fakeTool({ name: 'timeout' })
    const timeouts = Array.from(
      { length: 4 },
      (
        _,
        index,
      ) => runFile({
        command: fake.command,
        args: [String(index)],
        options: { timeout: 1000 },
        cacheMs: 0,
      }).then(
        () => undefined,
        error => error,
      ),
    )
    const queued = runFile({
      command: fake.command,
      args: ['queued'],
      options: {},
    })

    try {
      for (const failure of await Promise.all(timeouts)) {
        expect(failure).toMatchObject({
          killed: true,
          signal: 'SIGKILL',
        })
      }
    } finally {
      writeFileSync(
        fake.release,
        '',
      )
      await queued
    }

    expect((await queued).stdout).toContain('README.md')

    const retry = fakeTool({ name: 'failed-read' })
    const request = {
      command: retry.command,
      args: ['fail'],
      options: {},
      cacheMs: 1000,
    }
    await expect(runFile(request)).rejects.toMatchObject({ code: 7 })
    writeFileSync(
      retry.release,
      '',
    )
    expect((await runFile(request)).stdout).toContain('README.md')
    const failed = await runProcess({
      command: process.execPath,
      args: [
        '-e',
        'process.stdout.write("partial"); process.exit(7)',
      ],
    })
    expect(failed.error).toBeUndefined()
    expect(failed).toMatchObject({
      status: 7,
      stdout: 'partial',
    })
  },
)

test(
  'Continue yields during a slow terminal check and refuses an attachment changed during that check',
  async () => {
    const titan = await othrys.titan()
    await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--key',
        'outside-probe',
        '--title',
        'Outside work',
      ],
    })
    const outsideAgent = {
      provider: 'codex',
      sessionId: 'outside-probe',
      cwd: titan.folder({ name: 'outside' }),
    }
    await titan.owner({
      args: [
        'push',
        '--key',
        'outside-probe',
        '--file',
        '-',
      ],
      input: JSON.stringify({
        agent: outsideAgent,
        terminal: {
          pid: '123',
          tty: '/dev/ttys099',
        },
        activity: 'working',
      }),
    })
    const { worker: agent } = await titan.startTask({ key: 'ps-ack-worker' })
    const worker = await titan.task({ key: 'ps-ack-worker' })
    const page = await titan.page()
    const fake = fakeTool({
      name: 'presence',
      tool: 'ps',
    })
    const originalPath = process.env.PATH
    process.env.PATH = `${fake.folder}:${originalPath}`
    const check = titan.ownerRefused({
      args: [
        'task',
        'continue',
        'outside-probe',
        '--check',
      ],
    })

    try {
      await until({
        what: 'the terminal probe starts',
        check: () => existsSync(fake.calls),
      })
      await sendsAck({
        titan,
        page,
        task: worker.id,
        label: 'ps',
        agent,
        stuck: fake.stuck,
      })
      const health = await fetch(`http://127.0.0.1:${othrys.port()}/health`)
      expect(health.ok).toBe(true)
      await titan.owner({
        args: [
          'push',
          '--key',
          'outside-probe',
          '--file',
          '-',
        ],
        input: JSON.stringify({
          agent: outsideAgent,
          terminal: {
            pid: '124',
            tty: '/dev/ttys100',
          },
          activity: 'working',
        }),
      })
      writeFileSync(
        fake.release,
        '',
      )
      expect(await check).toMatchObject({ code: 'SESSION_CONFLICT' })
    } finally {
      writeFileSync(
        fake.release,
        '',
      )
      process.env.PATH = originalPath
      page.close()
      await check.catch(() => {})
    }
  },
)

test(
  'a slow pull-request follow leaves Titan and worker send acknowledgements responsive',
  async () => {
    const titan = await othrys.titan()
    const { worker: agent } = await titan.startTask({ key: 'gh-ack-worker' })
    const worker = await titan.task({ key: 'gh-ack-worker' })
    const page = await titan.page()
    const fake = fakeTool({
      name: 'github-follow',
      tool: 'gh',
    })
    const originalTool = process.env.OTHRYS_GH
    process.env.OTHRYS_GH = fake.command

    try {
      await titan.owner({
        args: [
          'link',
          worker.id,
          '--url',
          'https://github.com/fixture/repo/pull/17',
        ],
      })
      await until({
        what: 'the pull-request follow starts',
        check: () => existsSync(fake.calls),
      })
      await sendsAck({
        titan,
        page,
        task: worker.id,
        label: 'gh',
        agent,
        stuck: fake.stuck,
      })
    } finally {
      writeFileSync(
        fake.release,
        '',
      )

      if (originalTool === undefined) {
        delete process.env.OTHRYS_GH
      } else {
        process.env.OTHRYS_GH = originalTool
      }

      page.close()
      await titan.owner({
        args: [
          'task',
          'hide',
          worker.id,
        ],
      })
    }
  },
)

test(
  'Node CLI scripts run without executable shims and preserve literal arguments',
  async () => {
    const command = join(
      process.env.TMPDIR!,
      'artifact lookup.mjs',
    )
    writeFileSync(
      command,
      'console.log(JSON.stringify(process.argv.slice(2)))\n',
    )
    const args = [
      'api',
      '/actions/artifacts?name=voice&per_page=100',
      'path with spaces',
    ]
    const result = await runFile({
      command,
      args,
      options: {},
    })
    expect(JSON.parse(result.stdout)).toEqual(args)
  },
)

test(
  'a program that ends politely when its time is over has not answered',
  async () => {
    const stopped = await runProcess({
      command: 'sh',
      args: [
        '-c',
        'sleep 30 >/dev/null 2>&1 & sleeper=$!; trap "kill $sleeper; exit 0" TERM; wait',
      ],
      timeout: 1000,
    })
    expect(stopped.status).toBeNull()
  },
)
