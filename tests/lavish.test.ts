import { loadTitan } from '#core/store.ts'
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeAll, expect, test } from 'vitest'
import { othrys, parsed, startOthrys, until, type AgentSession, type Othrys, type Output, type Titan } from './setup/othrys.ts'

let app: Othrys

beforeAll(async () => {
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
  const executable = join(
    folder,
    'lavish-axi',
  )
  const page = join(
    folder,
    'review.html',
  )
  const reply = join(
    folder,
    'reply.md',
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
    '--executable',
    executable,
    ...extra,
  ]
  const read = ({ id }: { id: string }) => run({
    args: [
      'task',
      'source',
      'read',
      task,
      id,
    ],
  })
  const captured = ({ id }: { id: string }) => until({
    what: `the captured ${key} round ${id}`,
    check: async () => {
      const status = await read({ id })

      return Array.isArray(status.results) && status.results[0] ? status : undefined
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

  return {
    task,
    worker,
    folder,
    page,
    reply,
    executable,
    run,
    calls,
    armArgs,
    read,
    captured,
    deliver,
  }
}

const claimFlags = ({ status }: { status: Output }) => [
  '--session',
  String(status.claim.session),
  '--generation',
  JSON.stringify(status.claim.generation),
]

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
    await first.run({ args: first.armArgs({ id: 'round-one' }) })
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
        '--executable',
        second.executable,
      ],
    })
    expect(duplicate.status).toBe(2)
    expect(duplicate.stderr || duplicate.stdout).toContain('already belongs to an unfinished Lavish source')
    await second.run({ args: second.armArgs({ id: 'other-round' }) })
    await until({
      what: 'both server-managed polls',
      check: () => first.calls().length === 1 && second.calls().length === 1,
    })
    const listed = await first.run({
      args: [
        'task',
        'source',
        'list',
        first.task,
      ],
    })
    expect(listed.sources).toContainEqual(expect.objectContaining({
      id: 'round-one',
      state: 'running',
    }))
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
    const result = captured.results[0]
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
    second.deliver({ body: disconnected })
    const other = await second.captured({ id: 'other-round' })
    expect(other.results[0]).toMatchObject({
      stdout: disconnected,
      terminal: true,
    })
    await until({
      what: 'second worker receives its own disconnect round',
      check: () => second.worker.received.some(text => text.includes(other.results[0].message))
        && second.worker.answered > secondTurns,
    })
    expect(first.worker.received.some(text => text.includes(other.results[0].message))).toBe(false)

    await app.restart()
    const recovered = await first.read({ id: 'round-one' })
    expect(recovered.results).toHaveLength(1)
    expect(recovered.results[0]).toMatchObject({
      message: result.message,
      run: result.run,
      stdout: feedback,
    })
    expect(recovered.claim.generation).toEqual(captured.claim.generation)
    const restoredMessages = card({ task: first.task }).steering
    expect(restoredMessages?.filter(message => message.id === result.message)).toHaveLength(1)
    expect(first.calls()).toEqual([{ action: 'poll' }])
    expect(second.calls()).toEqual([{ action: 'poll' }])

    await first.run({
      args: [
        'task',
        'ack',
        first.task,
        result.message,
        ...claimFlags({ status: recovered }),
      ],
    })
    expect((await first.read({ id: 'round-one' })).results[0].handled).toBeUndefined()
    const next = first.armArgs({
      id: 'round-two',
      extra: [
        '--after',
        'round-one',
        '--sequence',
        String(result.sequence),
        '--agent-reply-file',
        first.reply,
        ...claimFlags({ status: recovered }),
      ],
    })
    await first.run({ args: next })
    await until({
      what: 'the reply and next listener',
      check: () => first.calls().length === 3,
    })
    await first.run({ args: next })
    expect(first.calls()).toEqual([
      { action: 'poll' },
      {
        action: 'reply',
        text: 'The requested edits are applied.',
      },
      { action: 'poll' },
    ])
    const final = 'session:\n  status: feedback\n  session_ended: true\nprompts[1]{tag,text}:\n  message,"One last edit"\n'
    first.deliver({ body: final })
    const last = await first.captured({ id: 'round-two' })
    expect(last.results[0]).toMatchObject({
      stdout: final,
      terminal: true,
    })
    await until({
      what: 'the assigned worker to receive the final round after restart',
      check: () => app.codex.sessions.some(session => session.cwd === first.folder
        && session.received.some(text => text.includes(last.results[0].message))),
    })
    const current = await titan.agent({ cwd: first.folder })
    const acknowledge = await command({
      titan,
      worker: current,
      args: [
        'task',
        'ack',
        first.task,
        last.results[0].message,
        ...claimFlags({ status: last }),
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
          String(last.results[0].sequence),
          '--agent-reply-file',
          first.reply,
          ...claimFlags({ status: last }),
        ],
      }),
    })
    expect(terminalRearm.status).toBe(2)
    expect(terminalRearm.stderr || terminalRearm.stdout).toContain('ends listening')
    await first.run({
      args: [
        'task',
        'source',
        'handled',
        first.task,
        'round-two',
        String(last.results[0].sequence),
        ...claimFlags({ status: last }),
      ],
    })
    expect(await first.read({ id: 'round-two' })).toMatchObject({
      state: 'retired',
      results: 'none: no unread results',
    })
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
    await page.run({ args: page.armArgs({ id: 'waiting' }) })
    await stopped.run({ args: stopped.armArgs({ id: 'stop-round' }) })
    await until({
      what: 'the listeners start before restart',
      check: () => page.calls().length === 1 && stopped.calls().length === 1,
    })
    await stopped.run({
      args: [
        'task',
        'source',
        'stop',
        stopped.task,
        'stop-round',
      ],
    })
    const stoppedResult = await stopped.captured({ id: 'stop-round' })
    expect(stoppedResult.results[0]).toMatchObject({ outcome: 'stopped' })
    await app.restart()
    const interrupted = await page.captured({ id: 'waiting' })
    expect(interrupted.results[0]).toMatchObject({ outcome: 'interrupted' })
    expect(page.calls()).toEqual([{ action: 'poll' }])
    expect((await stopped.read({ id: 'stop-round' })).results[0].message).toBe(stoppedResult.results[0].message)
    expect(stopped.calls()).toEqual([{ action: 'poll' }])
  },
)
