// Runs for: apps/server/hooks, apps/server/projects, apps/server/titan, apps/server/workers
// Holds: a worker’s session is opened again in its task’s folder, also after it opened a pull request in another worktree or stood in a folder that is gone, and Titan hears at once when no folder is left.
import { renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeAll, expect, test } from 'vitest'
import { loadTitan } from '#store/store.ts'
import { applyDecision } from '#store/decision.ts'
import { withWriter } from '#store/writer.ts'
import { decidePush } from '#tasks/push.ts'
import type { AgentSession } from '../setup/agents.ts'
import { startOthrys, until, type Othrys, type Titan } from '../setup/othrys.ts'

let othrys: Othrys

beforeAll(async () => {
  othrys = await startOthrys({
    idleDelay: 100,
    stallCheckDelay: 250,
  })
})

const PULL_REQUEST = 'https://github.com/example/checkout/pull/7'

const closed = ({ worker }: { worker: AgentSession }) => until({
  what: 'the idle worker to close',
  check: () => worker.closed,
})

const folderAfter = async ({
  titan,
  key,
  text,
}: {
  titan: Titan
  key: string
  text: string
}) => {
  await titan.owner({
    args: [
      'send',
      '--task',
      (await titan.task({ key })).id,
      '--text',
      text,
    ],
  })
  const session = await until({
    what: 'the message to reach the worker',
    check: () => othrys.claude.sessions.find(({ received }) =>
      received.some(message => message.includes(text))),
  })

  return session.cwd
}

test(
  'a pull request opened from another worktree leaves the session in its task’s folder',
  async () => {
    const titan = await othrys.titan()
    const {
      folder,
      worker,
    } = await titan.startTask({ key: 'opens-pull-request' })
    const worktree = titan.folder({ name: 'worktree' })
    const report = join(
      process.env.OTHRYS_HOME!,
      'titans',
      titan.id,
      'spool',
      'pull-request.json',
    )
    writeFileSync(
      `${report}.tmp`,
      JSON.stringify({
        v: 1,
        id: 'hook-pull-request',
        at: '2026-12-26T06:00:00.000Z',
        harness: 'claude',
        event: 'PostToolUse',
        payload: {
          session_id: worker.id,
          cwd: worktree,
          tool_name: 'Bash',
          tool_input: { command: 'gh pr create --fill' },
          tool_response: { stdout: `${PULL_REQUEST}\n` },
        },
      }),
    )
    renameSync(
      `${report}.tmp`,
      report,
    )
    await until({
      what: 'the pull request to be linked to the task',
      check: () => Object.values(loadTitan({ titanId: titan.id }).state.cards)
        .some(card => card.links.some(link => link.url === PULL_REQUEST)),
    })
    await closed({ worker })

    expect(await folderAfter({
      titan,
      key: 'opens-pull-request',
      text: 'Take the review in',
    })).toBe(folder)
  },
)

test(
  'a session whose last folder is gone goes on in its task’s folder',
  async () => {
    const titan = await othrys.titan()
    const {
      folder,
      worker,
    } = await titan.startTask({ key: 'removed-worktree' })
    const worktree = titan.folder({ name: 'removed' })
    await closed({ worker })
    await withWriter({
      titanId: titan.id,
      fn: ({ writer }) => {
        const card = Object.values(writer.state.cards)
          .find(({ key }) => key === 'removed-worktree')!
        applyDecision({
          writer,
          decision: decidePush({
            state: writer.state,
            key: card.key,
            input: {
              agent: {
                ...card.agent!,
                cwd: worktree,
              },
            },
            meta: {
              id: 'moved-by-an-older-version',
              at: '2026-12-26T06:00:00.000Z',
              actor: 'othrys',
            },
          }),
        })
      },
    })
    rmSync(
      worktree,
      { recursive: true },
    )

    expect(await folderAfter({
      titan,
      key: 'removed-worktree',
      text: 'The job has ended',
    })).toBe(folder)
  },
)

test.each([
  { question: 'no question is open' },
  { question: 'a question to the owner is open' },
])(
  'Titan hears without delay that a worker cannot be woken when no folder is left and $question',
  async ({ question }) => {
    const titan = await othrys.titan()
    const main = await titan.chat({ text: 'Watch the workers.' })
    const {
      folder,
      worker,
    } = await titan.startTask({ key: 'no-folder' })
    await closed({ worker })

    if (question === 'a question to the owner is open') {
      await titan.owner({
        args: [
          'send',
          '--task',
          'no-folder',
          '--to-owner',
          '--actor',
          'titan',
          '--text',
          'Which sample comes first?',
        ],
      })
    }

    rmSync(
      folder,
      { recursive: true },
    )
    const alarms = () => main.received.filter(message =>
      message.includes(`the folder of its session, ${folder}, is gone`))
    await until({
      what: 'Titan to hear that the folder is gone',
      check: () => alarms().length > 0,
    })
    expect(alarms()).toHaveLength(1)
  },
)
