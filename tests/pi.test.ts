import { mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeAll, expect, test } from 'vitest'
import { transcriptPath } from '#workers/claude.ts'
import { startOthrys, until, type Othrys, type Titan } from './setup/othrys.ts'

let othrys: Othrys

beforeAll(async () => {
  othrys = await startOthrys()
})

test(
  'a Pi worker takes its brief, answers on the card and keeps its session for the next message',
  async () => {
    const titan = await othrys.titan()
    const {
      folder,
      worker,
    } = await titan.startTask({
      key: 'pi-work',
      harness: 'pi',
    })

    expect(worker.provider).toBe('pi')
    expect(worker.received[0]).toContain('Brief for pi-work')
    expect(await titan.task({ key: 'pi-work' })).toMatchObject({ worker: `pi:${worker.id}` })

    await titan.owner({
      args: [
        'send',
        '--task',
        'pi-work',
        '--text',
        'Now add the test',
      ],
    })
    await until({
      what: 'the follow-up reaches the same Pi session',
      check: () => worker.answered === 2,
    })
    expect(worker.received[1]).toContain('Now add the test')
    expect(othrys.pi.sessions.filter(session => session.cwd === folder)).toHaveLength(1)

    const { thread } = await titan.owner({
      args: [
        'task',
        'chat',
        'pi-work',
      ],
    })
    expect(thread.entries).toContainEqual(expect.objectContaining({ text: 'Now add the test' }))
    expect(thread.entries.at(-1)).toMatchObject({
      role: 'assistant',
      text: 'Pi: done 2',
    })
  },
)

test(
  'after a restart the next message resumes the same Pi session from its file',
  async () => {
    const titan = await othrys.titan()
    const {
      folder,
      worker,
    } = await titan.startTask({
      key: 'pi-restart',
      harness: 'pi',
    })
    await othrys.restart({ restored: { id: titan.id } })
    await titan.owner({
      args: [
        'send',
        '--task',
        'pi-restart',
        '--text',
        'Continue after the restart',
      ],
    })
    const resumed = await until({
      what: 'a resumed Pi session answers',
      check: () => othrys.pi.sessions.find(session => session.cwd === folder
        && session !== worker && session.answered === 1),
    })

    expect(resumed).toMatchObject({
      id: worker.id,
      resumed: true,
    })
    expect(resumed.received[0]).toContain('Continue after the restart')
  },
)

test(
  'Pi lists its models in the picker and a stopped turn ends as interrupted',
  async () => {
    const titan = await othrys.titan()
    const page = await titan.page()

    try {
      const answer = await page.send({
        name: 'models',
        args: ['pi'],
      }) as { models?: { value: string }[] }
      expect(answer.models?.map(model => model.value)).toEqual([
        'fake/quick',
        'fake/deep',
      ])
    } finally {
      page.close()
    }

    const { worker } = await titan.startTask({
      key: 'pi-stop',
      harness: 'pi',
    })
    await titan.owner({
      args: [
        'send',
        '--task',
        'pi-stop',
        '--text',
        '[hold] until stopped',
      ],
    })
    await until({
      what: 'the held prompt reaches Pi',
      check: () => worker.received.length === 2,
    })
    await titan.owner({
      args: [
        'task',
        'stop',
        'pi-stop',
      ],
    })
    await until({
      what: 'the stopped turn to end',
      check: () => worker.answered === 2,
    })
  },
)

test(
  'hooks setup refuses Pi, which reports through its own session',
  async () => {
    const titan = await othrys.titan()
    const refused = await titan.ownerRefused({
      args: [
        'setup',
        'hooks',
        '--harness',
        'pi',
      ],
    })
    expect(refused.error).toContain('Pi reports through its own session')
  },
)

test(
  'switching a Claude worker to Pi starts Pi with the way to the previous session',
  async () => {
    const titan = await othrys.titan()
    const {
      folder,
      worker,
    } = await titan.startTask({ key: 'to-pi' })
    await titan.owner({
      args: [
        'task',
        'send',
        'to-pi',
        '--text',
        'Continue the fix in Pi',
        '--harness',
        'pi',
      ],
    })
    const next = await until({
      what: 'the Pi session answers',
      check: () => othrys.pi.sessions.find(session => session.cwd === folder
        && session.answered === 1),
    })

    expect(next.received[0]).toContain('Continue the fix in Pi')
    expect(next.received[0]).toContain(`Read the previous session "claude-code:${worker.id}" completely before continuing.`)
    expect((await titan.task({ key: 'to-pi' })).worker).toBe(`pi:${next.id}`)
  },
)

const sendToTitan = ({
  titan,
  text,
}: {
  titan: Titan
  text: string
}) => titan.owner({
  args: [
    'titan',
    'send',
    '--text',
    text,
  ],
})

test(
  'Titan runs on Pi and carries the conversation when it switches to Claude Code and back',
  async () => {
    const titan = await othrys.titan()
    await titan.owner({
      args: [
        'account',
        'set',
        'pi:test',
        '--provider',
        'pi',
        '--folder',
        process.env.PI_CODING_AGENT_DIR!,
      ],
    })
    const page = await titan.page()

    try {
      const choose = async ({ harness }: { harness: string }) => expect((await page.send({
        name: 'titan-agent',
        args: [JSON.stringify({ harness })],
      })).type).toBe('receipt')

      await choose({ harness: 'pi' })
      await sendToTitan({
        titan,
        text: 'remember the codename Bluebird',
      })
      const onPi = await until({
        what: 'Titan answers on Pi',
        check: () => othrys.pi.sessions.find(session => session.env.OTHRYS_TITAN === titan.id
          && session.answered === 1),
      })

      await choose({ harness: 'claude' })
      await sendToTitan({
        titan,
        text: 'what was it?',
      })
      const onClaude = await until({
        what: 'Claude Code hears the next message',
        check: () => othrys.claude.sessions.find(session => session.env.OTHRYS_TITAN === titan.id
          && session.received.some(text => text.endsWith('what was it?'))),
      })
      expect(onClaude.resumed).toBe(true)
      const carried = readFileSync(
        transcriptPath({
          cwd: onClaude.cwd,
          session: onClaude.id,
          folder: onClaude.env.CLAUDE_CONFIG_DIR,
        }),
        'utf8',
      )
      expect(carried).toContain('remember the codename Bluebird')
      expect(carried).toContain('Pi: done 1')

      await choose({ harness: 'pi' })
      await sendToTitan({
        titan,
        text: 'and now?',
      })
      const back = await until({
        what: 'Titan answers on Pi again',
        check: () => othrys.pi.sessions.find(session => session.env.OTHRYS_TITAN === titan.id
          && session !== onPi && session.received.some(text => text.endsWith('and now?'))),
      })
      expect(back.resumed).toBe(true)
    } finally {
      page.close()
    }
  },
)

test(
  'a Pi account on a folder with no login says so in the model picker instead of listing nothing',
  async () => {
    const titan = await othrys.titan()
    const folder = join(
      process.env.HOME!,
      '.pi',
    )
    mkdirSync(
      folder,
      { recursive: true },
    )
    await titan.owner({
      args: [
        'account',
        'set',
        'pi:home',
        '--provider',
        'pi',
        '--folder',
        folder,
      ],
    })
    const page = await titan.page()

    try {
      expect(await page.send({
        name: 'models',
        args: [
          'pi',
          'pi:home',
        ],
      })).toMatchObject({
        type: 'error',
        code: 'CATALOG_UNAVAILABLE',
        error: expect.stringContaining(`Pi lists no models in ${folder}.`),
      })
    } finally {
      page.close()
      await titan.owner({
        args: [
          'account',
          'remove',
          'pi:home',
        ],
      })
    }
  },
)
