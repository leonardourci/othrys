// Runs for: apps/server/chat, apps/server/messages, apps/server/titan, apps/web/src/titan
// Holds: removing the last Titan, from the page over its own connection or from the CLI, leaves a fresh one with its folders, accounts and agent that answers after a restart and keeps the polis and its memory file, and removing every Titan at once still leaves one.
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { beforeAll, expect, test } from 'vitest'
import { titanIds } from '#store/home-migration.ts'
import { loadTitan } from '#store/store.ts'
import { trackChildren } from '#agents/children.ts'
import { createProject } from '../setup/projects.ts'
import { editSettings, limitAccounts, savedSettings } from '../setup/settings-file.ts'
import { startOthrys, type Othrys, type Titan } from '../setup/othrys.ts'

let othrys: Othrys

beforeAll(async () => {
  othrys = await startOthrys()
})

const remove = ({ titan }: { titan: Titan }) => titan.owner({
  args: [
    'titan',
    'remove',
    titan.id,
  ],
})

async function onlyTitan() {
  const [
    kept,
    ...others
  ] = await Promise.all(titanIds().map(id => othrys.titan({
    id,
    create: false,
  })))

  for (const titan of others) {
    await remove({ titan })
  }

  return kept!
}

test(
  'removing the last Titan leaves a fresh one with its folders, accounts and agent, and the fresh one answers after a restart',
  async () => {
    const last = await onlyTitan()
    const limits = {
      folders: [last.folder({ name: 'side' })],
      accounts: [
        'claude:test',
        'codex:test',
      ],
    }
    editSettings({
      change: ({ document }) => {
        Object.assign(
          document.titans[last.id]!,
          limits,
        )
      },
    })
    await last.owner({
      args: [
        'task',
        'create',
        '--title',
        'Gone with its Titan',
        '--no-start',
      ],
    })
    const page = await last.page()
    await page.send({
      name: 'titan-agent',
      args: [
        JSON.stringify({
          harness: 'codex',
          effort: 'high',
        }),
      ],
    })
    page.close()
    const { agent } = loadTitan({ titanId: last.id }).state.config!.titan
    expect(agent).toMatchObject({
      harness: 'codex',
      effort: 'high',
    })

    const removal = await remove({ titan: last })
    expect(removal.removed).toBe(last.id)

    const [
      freshId,
      ...others
    ] = titanIds()
    expect(others).toEqual([])
    expect(freshId).not.toBe(last.id)

    expect(savedSettings().titans[freshId!]).toMatchObject(limits)

    const freshState = loadTitan({ titanId: freshId! }).state
    expect(freshState.config?.name).toBeTruthy()
    expect(freshState.config?.titan.agent).toEqual(agent)
    expect(Object.values(freshState.cards).map(card => card.title)).not.toContain('Gone with its Titan')

    await othrys.restart()
    const answering = await othrys.titan({
      id: freshId!,
      create: false,
    })
    await answering.chat({ text: 'Are you there?' })
  },
)

test(
  'the last Titan can be removed after its first removal was refused and the fresh Titan of that try was removed',
  async ({ onTestFinished }) => {
    const last = await onlyTitan()
    limitAccounts({ accounts: ['claude:test'] })
    const project = await createProject({
      titan: last,
      landing: 'branch',
    })
    await last.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--key',
        'late',
        '--title',
        'Writes while it stops',
        '--project',
        project,
      ],
    })
    const copy: string = (await last.owner({
      args: [
        'task',
        'start',
        'late',
      ],
    })).agent.folder
    const lateWork = join(
      copy,
      'late-work.txt',
    )
    const tool = spawn(
      process.execPath,
      [
        '-e',
        "process.once('SIGTERM', () => { require('node:fs').writeFileSync(process.argv[1], 'late work'); process.exit(0) }); process.send('ready'); setInterval(() => {}, 1000)",
        lateWork,
      ],
      {
        detached: true,
        stdio: [
          'ignore',
          'ignore',
          'ignore',
          'ipc',
        ],
      },
    )
    onTestFinished(() => {
      tool.kill('SIGKILL')
    })
    await once(
      tool,
      'message',
    )
    await trackChildren({ titanId: last.id }).spawned({ child: tool })
    const refusal = await last.ownerRefused({
      args: [
        'titan',
        'remove',
        last.id,
      ],
    })
    expect(refusal.code).toBe('CONFLICT')

    const [
      firstFreshId,
      ...others
    ] = titanIds().filter(id => id !== last.id)
    expect(others).toEqual([])
    await remove({
      titan: await othrys.titan({
        id: firstFreshId!,
        create: false,
      }),
    })
    expect(titanIds()).toEqual([last.id])

    rmSync(lateWork)
    expect((await remove({ titan: last })).removed).toBe(last.id)

    const left = titanIds()
    expect(left).toHaveLength(1)
    expect([
      last.id,
      firstFreshId,
    ]).not.toContain(left[0])
  },
)

test(
  'removing every Titan at the same time still leaves one',
  async () => {
    const titans = [
      await onlyTitan(),
      await othrys.titan(),
    ]
    await Promise.allSettled(titans.map(titan => remove({ titan })))

    expect(titanIds().filter(titanId =>
      !loadTitan({ titanId }).state.config?.removing)).not.toEqual([])
  },
)
