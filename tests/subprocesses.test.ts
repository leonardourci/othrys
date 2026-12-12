import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test, vi } from 'vitest'
import { runFile, runProcess } from '#core/run-process.ts'
import { until } from './setup/othrys.ts'

const fakeTool = ({
  name,
  tool = 'git',
}: {
  name: string
  tool?: string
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
  writeFileSync(
    command,
    `#!${process.execPath}
const fs = require('node:fs');
process.on('SIGTERM', () => {});
const folder = ${JSON.stringify(folder)};
fs.appendFileSync(${JSON.stringify(calls)}, process.argv.slice(2).join(' ') + '\\n');
fs.writeFileSync(folder + '/' + process.pid + '.started', '');
if (process.argv.includes('fail') && !fs.existsSync(${JSON.stringify(release)})) process.exit(7);
const end = Date.now() + 10000;
const wait = setInterval(() => {
  if (fs.existsSync(${JSON.stringify(release)})) {
    clearInterval(wait);
    console.log('README.md\\0');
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
  }
}

test(
  'git fan-out is capped globally across both process APIs',
  async () => {
    const fake = fakeTool({ name: 'capped' })
    const pending = Array.from(
      { length: 8 },
      (
        _,
        index,
      ) => index % 2
        ? runFile({
          command: fake.command,
          args: [String(index)],
          options: {},
        })
        : runProcess({
          command: fake.command,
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
        )[0]) === process.pid && line.includes(fake.command))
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
      .split('\n')).toHaveLength(8)
  },
)

test(
  'observational reads share in-flight work and expire; commands without a cache run separately',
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
    const now = Date.now()
    const clock = vi.spyOn(
      Date,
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

