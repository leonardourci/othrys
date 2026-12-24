import { globSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeAll, expect, onTestFinished, test } from 'vitest'
import { askHost } from '#core/server-state.ts'
import { loadTitan } from '#core/store.ts'
import { transcriptPath } from '#workers/claude.ts'
import { editSettings, limitAccounts, savedSettings } from './setup/settings-file.ts'
import { startOthrys, until, type Othrys, type Titan } from './setup/othrys.ts'

let othrys: Othrys

beforeAll(async () => {
  othrys = await startOthrys()
})

type Saved = ReturnType<typeof savedSettings>

const restoreAccountsAndLevels = ({ saved }: { saved: Saved }) => editSettings({
  change: ({ document }) => {
    document.accounts = saved.accounts
    document.dispatch.levels = saved.dispatch.levels
  },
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

    const livePage = await titan.page()

    try {
      const { thread } = await livePage.send({
        name: 'thread',
        args: ['pi-work'],
      }) as {
        thread: {
          entries: {
            role: string
            text: string
          }[]
        }
      }
      expect(thread.entries.filter(entry => entry.role === 'assistant' && entry.text === 'Pi: done 1')).toHaveLength(1)
    } finally {
      livePage.close()
    }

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
  'a restart during a Pi Titan turn resumes it once in the same native session',
  async () => {
    const titan = await othrys.titan()
    const page = await titan.page()

    try {
      await page.send({
        name: 'titan-agent',
        args: [JSON.stringify({ harness: 'pi' })],
      })
      await sendToTitan({
        titan,
        text: '[hold] synthetic interrupted turn',
      })
      const first = await until({
        what: 'Pi starts the held Titan turn',
        check: () => othrys.pi.sessions.find(session => session.env.OTHRYS_TITAN === titan.id
          && session.received.some(text => text.includes('[hold]'))),
      })
      await othrys.restart()
      const resumed = await until({
        what: 'Pi resumes the cut Titan turn',
        check: () => othrys.pi.sessions.find(session => session.env.OTHRYS_TITAN === titan.id
          && session !== first && session.received.length > 0),
      })
      expect(resumed).toMatchObject({
        id: first.id,
        resumed: true,
      })
      expect(resumed.received).toHaveLength(1)
      expect(resumed.received[0]).toContain('restart cut your last turn')
      othrys.pi.release({ session: resumed.id })
      await until({
        what: 'the resumed Pi Titan turn ends',
        check: () => resumed.answered === 1,
      })
    } finally {
      page.close()
    }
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
      }) as {
        models?: {
          value: string
          efforts?: string[]
        }[]
      }
      expect(answer.models?.map(model => model.value)).toEqual([
        'fake/quick',
        'fake/deep',
      ])
      expect(answer.models?.map(model => model.efforts)).toEqual([
        [
          'off',
          'minimal',
          'low',
          'medium',
          'high',
        ],
        [
          'off',
          'low',
          'high',
          'xhigh',
          'max',
        ],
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
    const saved = savedSettings()
    onTestFinished(() => restoreAccountsAndLevels({ saved }))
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

      const conversation = async () => {
        const { thread } = await page.send({
          name: 'thread',
          args: ['$titan'],
        }) as {
          thread: { conversation: { entries: { text: string }[] } }
        }

        return thread.conversation.entries
      }

      await sendToTitan({
        titan,
        text: '[fail] a synthetic Titan failure',
      })
      await until({
        what: 'the Pi Titan failure is visible after its turn ends',
        check: async () => (await conversation()).some(entry => entry.text.includes('Synthetic Pi provider failure'))
          && othrys.home().scopes[titan.id]?.queue?.chat?.working === false,
      })
      expect((await conversation()).filter(entry => entry.text.includes('Synthetic Pi provider failure'))).toHaveLength(1)

      expect((await page.send({
        name: 'titan-agent',
        args: [
          JSON.stringify({
            harness: 'pi',
            model: 'fake/deep',
            effort: 'low',
          }),
        ],
      })).type).toBe('receipt')
      await sendToTitan({
        titan,
        text: 'continue with the other Pi model',
      })
      const changed = await until({
        what: 'the new Pi model answers on the same native session',
        check: () => othrys.pi.sessions.find(session => session.env.OTHRYS_TITAN === titan.id
          && session !== onPi && session.answered === 1),
      })
      expect(changed.id).toBe(onPi.id)
      expect(changed).toMatchObject({
        resumed: true,
        model: 'fake/deep',
        effort: 'low',
      })
      expect((await conversation()).filter(entry => entry.text.includes('Synthetic Pi provider failure'))).toHaveLength(1)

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
      await until({
        what: 'the carried Pi turn ends',
        check: () => back.answered === 1,
      })
      const [path] = globSync(`${back.env.PI_CODING_AGENT_DIR}/sessions/**/*${back.id}*.jsonl`)
      const last = readFileSync(
        path!,
        'utf8',
      ).trim()
        .split('\n')
        .map(line => JSON.parse(line))
        .at(-1)
      expect(last.message).toMatchObject({
        stopReason: 'stop',
        content: [
          {
            type: 'text',
            text: 'Pi: done 1',
          },
        ],
      })
      expect((await conversation()).filter(entry => entry.text.includes('Synthetic Pi provider failure'))).toHaveLength(1)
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

test(
  'Pi provider errors are visible in the card conversation',
  async () => {
    const titan = await othrys.titan()
    const { worker } = await titan.startTask({
      key: 'pi-error',
      harness: 'pi',
    })
    await titan.owner({
      args: [
        'send',
        '--task',
        'pi-error',
        '--text',
        '[fail] a synthetic failure',
      ],
    })
    await until({
      what: 'the failed Pi turn ends',
      check: () => worker.answered === 2,
    })
    const { thread } = await titan.owner({
      args: [
        'task',
        'chat',
        'pi-error',
      ],
    })
    expect(thread.entries).toContainEqual(expect.objectContaining({ text: expect.stringContaining('Synthetic Pi provider failure') }))

    await titan.owner({
      args: [
        'send',
        '--task',
        'pi-error',
        '--text',
        '[expired-openai] synthetic expired login',
      ],
    })
    await until({
      what: 'the expired-login turn ends',
      check: () => worker.answered === 3,
    })
    const expired = await titan.owner({
      args: [
        'task',
        'chat',
        'pi-error',
      ],
    })
    expect(expired.thread.entries).toContainEqual(expect.objectContaining({
      text: expect.stringContaining("Pi's OpenAI login expired. Sign in again with `pi auth login openai`"),
    }))
    await titan.owner({
      args: [
        'task',
        'send',
        'pi-error',
        '--text',
        'Continue with a working model',
        '--harness',
        'pi',
        '--model',
        'fake/deep',
      ],
    })
    await until({
      what: 'a working Pi model answers after the login failure',
      check: () => worker.answered === 4,
    })
    expect(worker.model).toBe('fake/deep')
    const recovered = await titan.owner({
      args: [
        'task',
        'chat',
        'pi-error',
      ],
    })
    expect(recovered.thread.entries.at(-1)).toMatchObject({ text: 'Pi: done 4' })
  },
)

test(
  'Pi streams tools and text, takes a mid-turn message, changes model and effort, and reports usage',
  async () => {
    const titan = await othrys.titan()
    editSettings({
      change: ({ document }) => {
        document.global.focusMode = false
      },
    })
    const { worker } = await titan.startTask({
      key: 'pi-live',
      harness: 'pi',
    })
    const page = await titan.page()
    const chat = async () => (await page.send({
      name: 'thread',
      args: ['pi-live'],
    }) as {
      thread: {
        entries: {
          text: string
          kind: string
        }[]
      }
    }).thread

    try {
      await titan.owner({
        args: [
          'send',
          '--task',
          'pi-live',
          '--text',
          '[hold] use the synthetic tool',
        ],
      })
      await until({
        what: 'Pi live text before completion',
        check: async () => (await chat()).entries.some(entry => entry.text === 'Pi: working'),
      })
      await until({
        what: 'Pi tool call in the conversation',
        check: async () => (await chat()).entries.some(entry => entry.kind === 'tool'),
      })
      await titan.owner({
        args: [
          'send',
          '--task',
          'pi-live',
          '--text',
          'Steer this same turn',
        ],
      })
      await until({
        what: 'Pi takes a message mid-turn',
        check: () => worker.received.some(text => text.includes('Steer this same turn')),
      })
      expect(worker.answered).toBe(1)
      othrys.pi.release({ session: worker.id })
      await until({
        what: 'Pi finishes with the steered input',
        check: () => worker.answered === 2,
      })
      expect((await chat()).entries).toContainEqual(expect.objectContaining({ text: 'Pi: done 2' }))
      await titan.owner({
        args: [
          'task',
          'send',
          'pi-live',
          '--text',
          'Use the changed settings',
          '--harness',
          'pi',
          '--model',
          'fake/deep',
          '--effort',
          'high',
        ],
      })
      await until({
        what: 'Pi answers with changed settings',
        check: () => {
          const card = Object.values(loadTitan({ titanId: titan.id }).state.cards).find(card => card.key === 'pi-live')!
          const failed = card.replies?.find(reply => reply.state === 'failed')

          if (failed) {
            throw new Error(failed.detail)
          }

          return worker.answered === 3
        },
      })
      expect(worker).toMatchObject({
        model: 'fake/deep',
        effort: 'high',
      })
      expect((await titan.owner({
        args: [
          'titan',
          'usage',
          '--task',
          'pi-live',
        ],
      }))).toMatchObject({ recorded: { cost: 0.003 } })
    } finally {
      page.close()
    }
  },
)

test(
  'a dispatch level selects a registered Pi account and its native model',
  async () => {
    const titan = await othrys.titan()
    const saved = savedSettings()
    await titan.owner({
      args: [
        'account',
        'set',
        'pi:level',
        '--provider',
        'pi',
        '--folder',
        process.env.PI_CODING_AGENT_DIR!,
      ],
    })
    onTestFinished(() => restoreAccountsAndLevels({ saved }))
    editSettings({
      change: ({ document }) => {
        document.dispatch.levels = {
          simple: {
            when: 'Synthetic Pi checks',
            effort: 'low',
            models: [
              {
                harness: 'pi',
                account: 'pi:level',
                model: 'fake/quick',
              },
            ],
          },
        }
      },
    })
    const folder = titan.folder({ name: 'pi-level' })
    await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--key',
        'pi-level',
        '--title',
        'Synthetic Pi level',
        '--folder',
        folder,
        '--brief',
        'Say hello',
      ],
    })
    await titan.owner({
      args: [
        'task',
        'start',
        'pi-level',
        '--level',
        'simple',
      ],
    })
    const worker = await until({
      what: 'the level starts Pi',
      check: () => othrys.pi.sessions.find(session => session.cwd === folder
        && session.answered === 1),
    })
    expect(worker).toMatchObject({
      model: 'fake/quick',
      effort: 'low',
    })
    expect(await titan.task({ key: 'pi-level' })).toMatchObject({ worker: `pi:${worker.id}` })
  },
)

test(
  'a Pi prompt refused before acceptance stays Not sent in the card',
  async () => {
    const titan = await othrys.titan()
    const { worker } = await titan.startTask({
      key: 'pi-refused',
      harness: 'pi',
    })
    await titan.owner({
      args: [
        'task',
        'send',
        'pi-refused',
        '--harness',
        'pi',
        '--text',
        '[refuse] this synthetic input',
      ],
    })
    await until({
      what: 'Pi refusal is retained',
      check: async () => {
        const { thread } = await titan.owner({
          args: [
            'task',
            'chat',
            'pi-refused',
          ],
        })

        return thread.entries.some((entry: {
          receipt?: string
          text?: string
        }) => entry.receipt === 'failed' && entry.text?.includes('[refuse]'))
      },
    })
    expect(worker.answered).toBe(1)
    expect(worker.received.some(text => text.includes('[refuse]'))).toBe(false)
  },
)

test(
  'Pi keeps the chosen effort after a native model change, next turn and restart',
  async () => {
    const titan = await othrys.titan()
    const {
      folder,
      worker,
    } = await titan.startTask({
      key: 'pi-effort',
      harness: 'pi',
    })
    const set = async ({
      setting,
      value,
    }: {
      setting: string
      value: string
    }) => askHost({
      titanId: titan.id,
      body: {
        action: 'set',
        card: 'pi-effort',
        setting,
        value,
        actor: 'cli',
      },
    })
    await set({
      setting: 'effort',
      value: 'low',
    })
    expect(worker.effort).toBe('low')
    await set({
      setting: 'model',
      value: 'fake/deep',
    })
    expect(worker.effort).toBe('low')
    await titan.owner({
      args: [
        'send',
        '--task',
        'pi-effort',
        '--text',
        'Keep the selected effort',
      ],
    })
    await until({
      what: 'the follow-up finishes at low effort',
      check: () => worker.answered === 2,
    })
    expect(worker.effort).toBe('low')
    await othrys.restart({ restored: { id: titan.id } })
    await titan.owner({
      args: [
        'send',
        '--task',
        'pi-effort',
        '--text',
        'Keep the effort after restart',
      ],
    })
    const resumed = await until({
      what: 'Pi resumes with the saved effort',
      check: () => othrys.pi.sessions.find(session => session.cwd === folder
        && session !== worker && session.answered === 1),
    })
    expect(resumed).toMatchObject({
      id: worker.id,
      model: 'fake/deep',
      effort: 'low',
    })
  },
)

test.each([
  { scope: 'worker' },
  { scope: 'Titan' },
] as const)(
  'Pi $scope pauses across restart and resumes its interrupted work once',
  async ({ scope }) => {
    const titan = await othrys.titan()
    const { worker } = await titan.startTask({
      key: 'pi-paused',
      harness: 'pi',
    })
    let target = worker

    if (scope === 'Titan') {
      const page = await titan.page()

      try {
        await page.send({
          name: 'titan-agent',
          args: [JSON.stringify({ harness: 'pi' })],
        })
      } finally {
        page.close()
      }

      await sendToTitan({
        titan,
        text: '[hold] keep the synthetic Titan turn running',
      })
      target = await until({
        what: 'the Pi Titan takes the held turn',
        check: () => othrys.pi.sessions.find(session => session.env.OTHRYS_TITAN === titan.id && session !== worker && session.received.some(text => text.includes('[hold]'))),
      })
    } else {
      await titan.owner({
        args: [
          'send',
          '--task',
          'pi-paused',
          '--text',
          '[hold] keep the synthetic worker turn running',
        ],
      })
      await until({
        what: 'the Pi worker takes the held turn',
        check: () => worker.received.length === 2,
      })
    }

    const args = scope === 'worker' ? [
      '--task',
      'pi-paused',
    ] : []
    await titan.owner({
      args: [
        'pause',
        ...args,
      ],
    })
    await until({
      what: 'pause closes the Pi process',
      check: () => target.closed,
    })
    const count = othrys.pi.sessions.filter(session => session.env.OTHRYS_TITAN === titan.id).length
    await othrys.restart({ restored: { id: titan.id } })
    const afterRestart = othrys.pi.sessions.filter(session => session.env.OTHRYS_TITAN === titan.id)
    expect(afterRestart).toHaveLength(count)
    expect((await titan.ownerRefused({
      args: [
        'task',
        'start',
        'pi-paused',
        '--harness',
        'pi',
      ],
    })).code).toBe('PAUSED')
    await titan.owner({
      args: [
        'resume',
        ...args,
      ],
    })

    if (scope === 'Titan') {
      await sendToTitan({
        titan,
        text: 'Continue the synthetic Titan after its pause',
      })
    }

    const resumed = await until({
      what: 'Pi resumes its paused work',
      check: () => othrys.pi.sessions.find(session => session !== target
        && session.cwd === target.cwd && session.answered === 1),
    })
    expect(resumed.id).toBe(target.id)
    expect(resumed.received).toHaveLength(1)
  },
)

test(
  'Stop interrupts a Pi Titan and its next owner message continues normally',
  async () => {
    const titan = await othrys.titan()
    const page = await titan.page()

    try {
      await page.send({
        name: 'titan-agent',
        args: [JSON.stringify({ harness: 'pi' })],
      })
      await sendToTitan({
        titan,
        text: '[hold] wait for the owner to stop this turn',
      })
      const worker = await until({
        what: 'the Pi Titan starts its held turn',
        check: () => othrys.pi.sessions.find(session => session.env.OTHRYS_TITAN === titan.id && session.received.some(text => text.includes('[hold]'))),
      })
      await titan.owner({
        args: [
          'titan',
          'stop',
        ],
      })
      await sendToTitan({
        titan,
        text: 'Continue once after Stop',
      })
      const next = await until({
        what: 'Pi answers the next owner message',
        check: () => othrys.pi.sessions.find(session => session.env.OTHRYS_TITAN === titan.id && session.received.some(text => text.includes('Continue once after Stop')) && session.answered > 0),
      })
      expect(next.id).toBe(worker.id)
      expect(next.received.filter(text => text.includes('Continue once after Stop'))).toHaveLength(1)
    } finally {
      page.close()
    }
  },
)

test(
  'a Pi worker started by harness runs on the only Pi account, and a polis without a Pi account starts none until one is named with --once',
  async () => {
    const titan = await othrys.titan()
    const saved = savedSettings()
    editSettings({
      change: ({ document }) => {
        document.accounts = Object.fromEntries(Object.entries(document.accounts)
          .filter(([
            ,
            account,
          ]) => account.provider !== 'pi'))
      },
    })

    const other = mkdtempSync(join(
      tmpdir(),
      'pi-other-',
    ))
    const set = ({
      name,
      folder,
    }: {
      name: string
      folder: string
    }) => titan.owner({
      args: [
        'account',
        'set',
        name,
        '--provider',
        'pi',
        '--folder',
        folder,
      ],
    })
    onTestFinished(() => {
      restoreAccountsAndLevels({ saved })
      rmSync(
        other,
        {
          recursive: true,
          force: true,
        },
      )
    })
    await set({
      name: 'pi:solo',
      folder: process.env.PI_CODING_AGENT_DIR!,
    })

    const { worker } = await titan.startTask({
      key: 'pi-solo',
      harness: 'pi',
    })
    expect(worker.env.PI_CODING_AGENT_DIR).toBe(process.env.PI_CODING_AGENT_DIR)

    await set({
      name: 'pi:other',
      folder: other,
    })
    const folder = titan.folder({ name: 'pi-pick' })
    await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--key',
        'pi-pick',
        '--title',
        'Pick a Pi account',
        '--folder',
        folder,
        '--brief',
        'Say hello',
      ],
    })
    limitAccounts({
      accounts: [
        'claude:test',
        'codex:test',
      ],
    })
    onTestFinished(() => limitAccounts({}))
    const refused = await titan.ownerRefused({
      args: [
        'task',
        'start',
        'pi-pick',
        '--harness',
        'pi',
      ],
    })
    expect(refused.code).toBe('ACCOUNT_NOT_ALLOWED')
    expect(othrys.pi.sessions.some(session => session.cwd === folder)).toBe(false)

    await titan.owner({
      args: [
        'task',
        'start',
        'pi-pick',
        '--account',
        'pi:solo',
        '--once',
      ],
    })
    await until({
      what: 'the named Pi account to start the worker',
      check: () => othrys.pi.sessions.some(session => session.cwd === folder),
    })
  },
)
