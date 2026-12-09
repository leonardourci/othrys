import { loadTitan } from '#core/store.ts'
import { existsSync, mkdirSync, readFileSync, renameSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeAll, expect, test } from 'vitest'
import { othrys, parsed, startOthrys, until, type AgentSession, type Othrys, type Output, type Titan } from './setup/othrys.ts'

let app: Othrys
let executable: string

beforeAll(async () => {
  const bin = join(
    process.env.TMPDIR!,
    'review-bin',
  )
  mkdirSync(bin)
  executable = join(
    bin,
    'lavish-axi',
  )
  writeFileSync(
    executable,
    readFileSync(join(
      import.meta.dirname,
      'setup',
      'fixtures',
      'lavish-axi.mjs',
    )),
    { mode: 0o755 },
  )
  process.env.PATH = `${bin}:${process.env.PATH}`
  app = await startOthrys()
})

const command = async ({
  titan,
  worker,
  args,
}: {
  titan: Titan
  worker: AgentSession
  args: string[]
}) => othrys({
  args: [
    ...args,
    '--titan',
    titan.id,
    '--json',
  ],
  env: worker.env,
})

async function review({
  titan,
  key,
}: {
  titan: Titan
  key: string
}) {
  const {
    folder,
    worker,
  } = await titan.startTask({
    key,
    harness: 'codex',
  })
  const task = (await titan.task({ key })).id as string
  const page = join(
    folder,
    'review.html',
  )
  const reply = join(
    folder,
    'reply.md',
  )
  writeFileSync(
    page,
    '<html>Review this chart</html>',
  )
  writeFileSync(
    reply,
    'The requested edits are applied.',
  )

  const run = async ({ args }: { args: string[] }): Promise<Output> => {
    const result = await command({
      titan,
      worker,
      args,
    })
    expect(
      result.status,
      result.stderr || result.stdout,
    ).toBe(0)

    return parsed(result)
  }

  const calls = () => {
    const path = join(
      folder,
      'lavish-calls.jsonl',
    )

    return existsSync(path)
      ? readFileSync(
        path,
        'utf8',
      ).trim()
        .split('\n')
        .map(line => JSON.parse(line) as {
          action: string
          text?: string
          owner?: string
        })
      : []
  }

  const armArgs = ({
    id,
    extra = [],
  }: {
    id: string
    extra?: string[]
  }) => [
    'task',
    'source',
    'lavish',
    task,
    id,
    '--page',
    page,
    ...extra,
  ]
  const taskLog = join(
    process.env.OTHRYS_HOME!,
    'titans',
    titan.id,
    'tasks',
    task,
    'task.log',
  )
  const records = () => readFileSync(
    taskLog,
    'utf8',
  ).trimEnd()
    .split('\n')
    .map(line => JSON.parse(line).event)
  const result = ({ id }: { id: string }) => records().find(event => event?.type === 'task.source.result' && event.data.source === id)?.data.result
  const captured = ({ id }: { id: string }) => until({
    what: `the captured ${key} round ${id} and its assignment notice`,
    check: () => {
      const capture = result({ id })
      const notice = capture && records().find(event => event?.type === 'card.replied' && event.data.reply.startsWith(`source-notice:${capture.message}:`))?.data.text
      const claim = notice?.match(/--session '([^']+)' --generation '([^']+)'/)

      return claim ? {
        result: capture,
        claimFlags: [
          '--session',
          claim[1],
          '--generation',
          claim[2],
        ],
      } : undefined
    },
  })

  const deliver = ({ body }: { body: string }) => {
    const staging = join(
      folder,
      'deliver.tmp',
    )
    writeFileSync(
      staging,
      body,
    )
    renameSync(
      staging,
      join(
        folder,
        'deliver.toon',
      ),
    )
  }

  const finish = async ({ id }: { id: string }) => {
    deliver({ body: 'session:\n  status: browser_disconnected\n' })
    const capturedRound = await captured({ id })
    await until({
      what: 'the completed fixture round has reached its worker and finished',
      check: () => worker.received.some(text => text.includes(capturedRound.result.message))
        && loadTitan({ titanId: titan.id }).state.cards[task]?.sessionActivity === 'finished',
    })
  }

  return {
    task,
    worker,
    folder,
    page,
    reply,
    run,
    calls,
    armArgs,
    records,
    result,
    captured,
    deliver,
    finish,
  }
}

test(
  'an idle Codex worker receives managed Lavish rounds, with a stable result across restart and terminal feedback',
  async () => {
    const titan = await app.titan()
    const first = await review({
      titan,
      key: 'review-one',
    })
    const second = await review({
      titan,
      key: 'review-two',
    })
    const firstArm = await first.run({ args: first.armArgs({ id: 'round-one' }) })
    const duplicate = await command({
      titan,
      worker: second.worker,
      args: [
        'task',
        'source',
        'lavish',
        second.task,
        'wrong-review',
        '--page',
        first.page,
      ],
    })
    expect(duplicate.status).toBe(2)
    expect(duplicate.stderr || duplicate.stdout).toContain('already belongs to an unfinished Lavish source')
    const secondArm = await second.run({ args: second.armArgs({ id: 'other-round' }) })
    await until({
      what: 'both server-managed polls',
      check: () => first.calls().length === 1 && second.calls().length === 1,
    })
    expect(first.records()).toContainEqual(expect.objectContaining({
      type: 'task.source.started',
      data: expect.objectContaining({ source: 'round-one' }),
    }))
    expect(first.calls()).toEqual([
      {
        action: 'poll',
        owner: firstArm.source.command.argv[3],
      },
    ])
    const card = ({ task }: { task: string }) => loadTitan({ titanId: titan.id }).state.cards[task]!
    await until({
      what: 'both workers have finished their turns in Othrys',
      check: () => [
        first,
        second,
      ].every(review => card({ task: review.task }).sessionActivity === 'finished'),
    })
    const firstTurns = first.worker.answered
    const secondTurns = second.worker.answered
    expect(firstTurns).toBe(first.worker.received.length)
    expect(secondTurns).toBe(second.worker.received.length)

    const feedback = 'session:\n  status: feedback\nprompts[2]{tag,text}:\n  message,"Enlarge the chart"\n  message,"Keep the legend"\n'
    first.deliver({ body: feedback })
    const captured = await first.captured({ id: 'round-one' })
    const result = captured.result
    expect(result).toMatchObject({
      stdout: feedback,
      terminal: false,
    })
    await until({
      what: 'first idle worker to finish the feedback notice turn',
      check: () => first.worker.received.some(text => text.includes(result.message))
        && first.worker.answered > firstTurns,
    })
    expect(first.worker.received.filter(text => text.includes(result.message))).toHaveLength(1)
    expect(second.worker.received.some(text => text.includes(result.message))).toBe(false)
    expect(second.worker.answered).toBe(secondTurns)

    const disconnected = 'session:\n  status: browser_disconnected\n'
    await titan.owner({
      args: [
        'task',
        'hold',
        second.task,
        '--reason',
        'Inspect before delivery',
      ],
    })
    second.deliver({ body: disconnected })
    await until({
      what: 'the held task retains the already-running poll result',
      check: () => second.result({ id: 'other-round' }),
    })
    expect(second.worker.answered).toBe(secondTurns)
    expect(second.worker.received.some(text => text.includes(second.result({ id: 'other-round' }).message))).toBe(false)
    await titan.owner({
      args: [
        'task',
        'release',
        second.task,
        '--reason',
        'Review now',
      ],
    })
    const other = await second.captured({ id: 'other-round' })
    expect(other.result).toMatchObject({
      stdout: disconnected,
      terminal: true,
    })
    await until({
      what: 'second worker receives its own disconnect round',
      check: () => second.worker.received.some(text => text.includes(other.result.message))
        && second.worker.answered > secondTurns,
    })
    expect(first.worker.received.some(text => text.includes(other.result.message))).toBe(false)

    await app.restart()
    const recovered = await first.captured({ id: 'round-one' })
    expect(recovered.result).toMatchObject({
      message: result.message,
      run: result.run,
      stdout: feedback,
    })
    expect(recovered.claimFlags).toEqual(captured.claimFlags)
    const restoredMessages = card({ task: first.task }).steering
    expect(restoredMessages?.filter(message => message.id === result.message)).toHaveLength(1)
    expect(first.calls()).toEqual([
      {
        action: 'poll',
        owner: firstArm.source.command.argv[3],
      },
    ])
    expect(second.calls()).toEqual([
      {
        action: 'poll',
        owner: secondArm.source.command.argv[3],
      },
    ])

    await first.run({
      args: [
        'task',
        'ack',
        first.task,
        result.message,
        ...recovered.claimFlags,
      ],
    })
    expect(first.records().some(event => event?.type === 'task.source.handled' && event.data.source === 'round-one')).toBe(false)
    const next = first.armArgs({
      id: 'round-two',
      extra: [
        '--after',
        'round-one',
        '--sequence',
        String(result.sequence),
        '--agent-reply-file',
        first.reply,
        ...recovered.claimFlags,
      ],
    })
    const nextArm = await first.run({ args: next })
    await until({
      what: 'the reply and next listener',
      check: () => first.calls().length === 3,
    })
    await first.run({ args: next })
    expect(first.calls()).toEqual([
      {
        action: 'poll',
        owner: firstArm.source.command.argv[3],
      },
      {
        action: 'reply',
        text: 'The requested edits are applied.',
      },
      {
        action: 'poll',
        owner: nextArm.source.command.argv[3],
      },
    ])
    expect(first.records().filter(event => event?.type === 'task.source.lavish.published' && event.data.source === 'round-two')).toHaveLength(1)
    const final = 'session:\n  status: feedback\n  session_ended: true\nprompts[1]{tag,text}:\n  message,"One last edit"\n'
    first.deliver({ body: final })
    const last = await first.captured({ id: 'round-two' })
    expect(last.result).toMatchObject({
      stdout: final,
      terminal: true,
    })
    await until({
      what: 'the assigned worker to receive the final round after restart',
      check: () => app.codex.sessions.some(session => session.cwd === first.folder
        && session.received.some(text => text.includes(last.result.message))),
    })
    const current = await titan.agent({ cwd: first.folder })
    const acknowledge = await command({
      titan,
      worker: current,
      args: [
        'task',
        'ack',
        first.task,
        last.result.message,
        ...last.claimFlags,
      ],
    })
    expect(
      acknowledge.status,
      acknowledge.stderr || acknowledge.stdout,
    ).toBe(0)
    const terminalRearm = await command({
      titan,
      worker: current,
      args: first.armArgs({
        id: 'round-three',
        extra: [
          '--after',
          'round-two',
          '--sequence',
          String(last.result.sequence),
          '--agent-reply-file',
          first.reply,
          ...last.claimFlags,
        ],
      }),
    })
    expect(terminalRearm.status).toBe(2)
    expect(terminalRearm.stderr || terminalRearm.stdout).toContain('ends listening')
    expect(await command({
      titan,
      worker: current,
      args: [
        'task',
        'source',
        'lavish-handled',
        first.task,
        'round-two',
        String(last.result.sequence),
        ...last.claimFlags,
      ],
    })).toMatchObject({ status: 0 })
    expect(first.records().filter(event => event?.type === 'task.source.handled' && event.data.source === 'round-two')).toHaveLength(1)
    expect(first.calls()).toHaveLength(3)
  },
)

test(
  'a restarted listener reports interruption rather than silently consuming another round',
  async () => {
    const titan = await app.titan()
    const page = await review({
      titan,
      key: 'interrupted-review',
    })
    const stopped = await review({
      titan,
      key: 'stopped-review',
    })
    const forbidden = await command({
      titan,
      worker: page.worker,
      args: [
        'task',
        'source',
        'register',
        page.task,
        'generic',
      ],
    })
    expect(forbidden.status).toBe(2)
    expect(forbidden.stderr || forbidden.stdout).toContain('Lavish')
    const waitingArm = await page.run({ args: page.armArgs({ id: 'waiting' }) })
    const stoppedArm = await stopped.run({ args: stopped.armArgs({ id: 'stop-round' }) })
    await until({
      what: 'the listeners start before restart',
      check: () => page.calls().length === 1 && stopped.calls().length === 1,
    })
    await stopped.run({
      args: [
        'task',
        'source',
        'lavish-stop',
        stopped.task,
        'stop-round',
      ],
    })
    const stoppedResult = await stopped.captured({ id: 'stop-round' })
    expect(stoppedResult.result).toMatchObject({ outcome: 'stopped' })
    await app.restart()
    const interrupted = await page.captured({ id: 'waiting' })
    expect(interrupted.result).toMatchObject({ outcome: 'interrupted' })
    expect(page.calls()).toEqual([
      {
        action: 'poll',
        owner: waitingArm.source.command.argv[3],
      },
    ])
    expect(stopped.result({ id: 'stop-round' }).message).toBe(stoppedResult.result.message)
    expect(stopped.calls()).toEqual([
      {
        action: 'poll',
        owner: stoppedArm.source.command.argv[3],
      },
    ])
  },
)

test(
  'the public review surface excludes generic sources and binds actions to the hosted worker',
  async () => {
    const titan = await app.titan()
    const first = await review({
      titan,
      key: 'bounded-review',
    })
    const other = await review({
      titan,
      key: 'other-review',
    })
    await titan.owner({
      args: [
        'task',
        'source',
        'register',
        first.task,
        'generic',
        '--executable',
        '/usr/bin/true',
        '--argv',
        '[]',
        '--cwd',
        first.folder,
      ],
    })
    const generic = await first.captured({ id: 'generic' })
    const refused = await Promise.all([
      [
        'task',
        'source',
        'list',
        first.task,
      ],
      [
        'task',
        'source',
        'read',
        first.task,
        'generic',
      ],
      [
        'task',
        'source',
        'stop',
        first.task,
        'generic',
      ],
      [
        'task',
        'source',
        'handled',
        first.task,
        'generic',
        String(generic.result.sequence),
        ...generic.claimFlags,
      ],
      [
        'task',
        'source',
        'lavish-stop',
        first.task,
        'generic',
      ],
      [
        'task',
        'source',
        'lavish-handled',
        first.task,
        'generic',
        String(generic.result.sequence),
        ...generic.claimFlags,
      ],
      first.armArgs({
        id: 'custom',
        extra: [
          '--executable',
          executable,
        ],
      }),
      [
        'task',
        'source',
        'lavish',
        first.task,
        'relative',
        '--page',
        'review.html',
      ],
      first.armArgs({
        id: 'unpaired-reply',
        extra: [
          '--agent-reply-file',
          first.reply,
        ],
      }),
    ].map(args => command({
      titan,
      worker: first.worker,
      args,
    })))
    expect(refused.map(result => result.status)).toEqual(Array(refused.length).fill(2))
    expect(first.records().filter(event => event?.type === 'task.source.handled')).toHaveLength(0)
    const wrongTask = await command({
      titan,
      worker: other.worker,
      args: first.armArgs({ id: 'wrong-task' }),
    })
    const wrongLaunch = await command({
      titan,
      worker: {
        ...first.worker,
        env: {
          ...first.worker.env,
          OTHRYS_STEERING_WORKER: 'old-worker',
        },
      },
      args: first.armArgs({ id: 'wrong-launch' }),
    })
    expect(wrongTask.status).toBe(2)
    expect(wrongTask.stderr || wrongTask.stdout).toContain('assigned hosted worker')
    expect(wrongLaunch.status).toBe(1)
    expect(wrongLaunch.stderr || wrongLaunch.stdout).toContain('no longer owns')
    renameSync(
      executable,
      executable + '.disabled',
    )

    try {
      const missing = await command({
        titan,
        worker: first.worker,
        args: first.armArgs({ id: 'not-installed' }),
      })
      expect(missing.status).toBe(2)
      expect(missing.stderr || missing.stdout).toContain('lavish-axi')
    } finally {
      renameSync(
        executable + '.disabled',
        executable,
      )
    }

    expect(first.records().filter(event => event?.type === 'task.source.registered')
      .map(event => event.data.source.id)).toEqual(['generic'])
    expect(first.calls()).toHaveLength(0)
  },
)

test(
  'equal round IDs on different tasks and Titans have distinct stable listener receipts',
  async () => {
    const titan = await app.titan()
    const otherTitan = await app.titan()
    const reviews = await Promise.all([
      review({
        titan,
        key: 'first-label',
      }),
      review({
        titan,
        key: 'second-label',
      }),
      review({
        titan: otherTitan,
        key: 'third-label',
      }),
    ])

    const armed = await Promise.all(reviews.map(async page => {
      const args = page.armArgs({ id: 'same-round' })
      const receipt = await page.run({ args })

      return {
        page,
        args,
        receipt,
      }
    }))
    const labels = armed.map(({ receipt }) => receipt.source.command.argv[3])
    expect(new Set(labels).size).toBe(armed.length)

    for (const {
      page,
      args,
      receipt,
    } of armed) {
      expect(receipt.listener).toMatch(/^Othrys:[a-f0-9]{64}$/)
      expect(receipt.next).toContain(receipt.listener)
      expect(receipt.source.command.argv).toEqual([
        'poll',
        page.page,
        '--owner',
        receipt.listener,
      ])
      const registered = page.records().find(event => event?.type === 'task.source.registered')
      expect(registered.data.source.command.argv).toEqual(receipt.source.command.argv)
      await until({
        what: 'the actual poll receives the same label',
        check: () => page.calls().length === 1,
      })
      expect(page.calls()).toEqual([
        {
          action: 'poll',
          owner: receipt.listener,
        },
      ])
      const retry = await page.run({ args })
      expect(retry.listener).toBe(receipt.listener)
      expect(retry.source.registration).toBe(receipt.source.registration)
      expect(page.calls()).toHaveLength(1)
      await page.finish({ id: 'same-round' })
    }
  },
)

test(
  'an existing internal Lavish action keeps its original argv and same-ID retry',
  async () => {
    const titan = await app.titan()
    const page = await review({
      titan,
      key: 'internal-review',
    })
    const args = [
      ...page.armArgs({ id: 'internal-round' }),
      '--executable',
      executable,
    ]
    const receipt = await titan.owner({ args })
    expect(receipt.source.command.argv).toEqual([
      'poll',
      page.page,
    ])
    expect(receipt.listener).toBeUndefined()
    const retry = await titan.owner({ args })
    expect(retry.source.registration).toBe(receipt.source.registration)
    await until({
      what: 'one internal poll',
      check: () => page.calls().length === 1,
    })
    expect(page.calls()).toEqual([{ action: 'poll' }])
    await page.finish({ id: 'internal-round' })
  },
)

test(
  'public arm rejects a non-HTML canonical target but accepts a canonical HTML alias',
  async () => {
    const titan = await app.titan()
    const page = await review({
      titan,
      key: 'canonical-review',
    })
    const alias = join(
      page.folder,
      'alias.html',
    )
    symlinkSync(
      page.reply,
      alias,
    )
    const args = [
      'task',
      'source',
      'lavish',
      page.task,
      'invalid-alias',
      '--page',
      alias,
    ]
    const invalid = await command({
      titan,
      worker: page.worker,
      args,
    })
    expect(invalid.status).toBe(2)
    expect(invalid.stderr || invalid.stdout).toContain('HTML')
    expect(page.records().some(event => event?.type === 'task.source.registered')).toBe(false)
    const validAlias = join(
      page.folder,
      'valid.htm',
    )
    symlinkSync(
      page.page,
      validAlias,
    )
    const receipt = await page.run({
      args: [
        'task',
        'source',
        'lavish',
        page.task,
        'valid-alias',
        '--page',
        validAlias,
      ],
    })
    expect(receipt.source.command.argv[1]).toBe(page.page)
    await page.finish({ id: 'valid-alias' })
  },
)

test(
  'present empty review flags are rejected instead of arming a new round',
  async () => {
    const titan = await app.titan()
    const reviewPage = await review({
      titan,
      key: 'empty-flags',
    })
    const flags = [
      '--after',
      '--session',
      '--generation',
      '--sequence',
      '--agent-reply-file',
    ]
    const outcomes = []

    for (const [
      index,
      flag,
    ] of flags.entries()) {
      const page = join(
        reviewPage.folder,
        `review-${index}.html`,
      )
      writeFileSync(
        page,
        '<html>Review</html>',
      )
      outcomes.push(await command({
        titan,
        worker: reviewPage.worker,
        args: [
          'task',
          'source',
          'lavish',
          reviewPage.task,
          `empty-${index}`,
          '--page',
          page,
          flag,
          '',
        ],
      }))
    }

    expect(outcomes.map(outcome => outcome.status)).toEqual(flags.map(() => 2))
    expect(reviewPage.records().some(event => event?.type === 'task.source.registered')).toBe(false)
  },
)
