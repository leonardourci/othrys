// Runs for: apps/server/accounts, apps/server/agents, apps/server/memory, apps/server/messages, apps/server/titan, apps/server/workers
import { appendFileSync, globSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { beforeAll, expect, onTestFinished, test } from 'vitest'
import { askHost } from '#app/server-state.ts'
import { loadTitan } from '#store/store.ts'
import { transcriptPath } from '#agents/claude.ts'
import type { ThreadPage } from '#chat/transcripts-read.ts'
import { editSettings, limitAccounts, savedSettings } from '../setup/settings-file.ts'
import { startOthrys, until, type AgentSession, type Othrys, type Titan } from '../setup/othrys.ts'
import { memoryFilePath } from '../setup/memory-path.ts'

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
  'a Pi Titan continues in the same native session after Stop, and resumes a turn a restart cut once',
  async () => {
    const titan = await othrys.titan()
    const page = await titan.page()

    try {
      await page.send({
        name: 'titan-agent',
        args: [JSON.stringify({ harness: 'pi' })],
      })
      const heard = ({ text }: { text: string }) => othrys.pi.sessions
        .filter(session => session.env.OTHRYS_TITAN === titan.id)
        .find(session => session.received.some(received => received.includes(text)))
      await sendToTitan({
        titan,
        text: '[hold] wait for the owner to stop this turn',
      })
      const first = await until({
        what: 'Pi starts the held Titan turn',
        check: () => heard({ text: '[hold] wait for the owner' }),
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
      const continued = await until({
        what: 'Pi answers the next owner message',
        check: () => {
          const session = heard({ text: 'Continue once after Stop' })

          return session && session.answered === session.received.length && session
        },
      })
      expect(continued.id).toBe(first.id)
      expect(continued.received.filter(text => text.includes('Continue once after Stop'))).toHaveLength(1)

      await sendToTitan({
        titan,
        text: '[hold] synthetic interrupted turn',
      })
      await until({
        what: 'Pi starts the next held turn',
        check: () => heard({ text: '[hold] synthetic interrupted turn' }),
      })
      const before = new Set(othrys.pi.sessions)
      await othrys.restart({ restored: titan })
      const resumed = await until({
        what: 'Pi resumes the cut Titan turn',
        check: () => othrys.pi.sessions.find(session => session.env.OTHRYS_TITAN === titan.id
          && !before.has(session) && session.received.length > 0),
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
    const stopped = await titan.task({ key: 'pi-stop' })
    expect(stopped.status).toBe('stopped')
    expect(JSON.stringify(stopped.attention)).toContain('interrupted')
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
    expect(refused.code).toBe('VALIDATION_ERROR')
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

test.each([
  { role: 'worker' },
  { role: 'Titan' },
])(
  'a Pi $role compacts natively, takes summary instructions and continues after repeated compactions',
  async ({ role }) => {
    const titan = await othrys.titan()
    let worker: AgentSession
    const titanFact = 'Pi Titan color is amber-cormorant-44.'
    const ownerFact = 'Pi owner badge is silver-fir-18.'

    if (role === 'worker') {
      ({ worker } = await titan.startTask({
        key: 'pi-compact',
        harness: 'pi',
      }))
    } else {
      for (const {
        file,
        text,
      } of [
          {
            file: `titans/${titan.id}.md`,
            text: titanFact,
          },
          {
            file: 'owner.md',
            text: ownerFact,
          },
        ]) {
        const path = memoryFilePath({ file })
        mkdirSync(
          dirname(path),
          { recursive: true },
        )
        writeFileSync(
          path,
          text,
        )
      }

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
        text: 'Remember the synthetic memory',
      })
      worker = await until({
        what: 'the Pi Titan answers before compaction',
        check: () => othrys.pi.sessions.find(session => session.env.OTHRYS_TITAN === titan.id
          && session.answered === 1),
      })
    }

    const card = () => Object.values(loadTitan({ titanId: titan.id }).state.cards)
      .find(card => role === 'Titan' ? card.id === '$titan' : card.key === 'pi-compact')!
    const heldInputs = () => role === 'Titan'
      ? othrys.home().scopes[titan.id]?.queue?.chat?.held ?? []
      : card().compaction?.inputs.map(input => input.id) ?? []
    const send = ({ text }: { text: string }) => role === 'Titan' ? sendToTitan({
      titan,
      text,
    }) : titan.owner({
      args: [
        'send',
        '--task',
        'pi-compact',
        '--text',
        text,
      ],
    })
    const usage = () => titan.owner({
      args: [
        'titan',
        'usage',
        ...role === 'worker' ? [
          '--task',
          'pi-compact',
        ] : [],
      ],
    })
    const firstCompact = await send({ text: '/compact' })

    const compactMessage = () => {
      const state = loadTitan({ titanId: titan.id }).state

      return state.titanMessages?.find(message => message.id === firstCompact.message)
    }

    const compactReply = () => card().replies?.find(reply => reply.id === firstCompact.reply.reply)
    const nativeCompactions = () => othrys.pi.compactions
      .filter(compaction => compaction.session === worker.id)
    await until({
      what: 'the first native Pi compaction ends',
      check: () => card().compaction?.operations.filter(operation => operation.trigger === 'manual'
        && operation.state === 'done').length === 1,
    })

    if (role === 'Titan') {
      expect(worker.contexts?.at(-1)).toContain(titanFact)
      expect(worker.contexts?.at(-1)).toContain(ownerFact)
      const page = await titan.page()

      try {
        const visible = await page.send({
          name: 'thread',
          args: ['$titan'],
        }) as {
          thread: { entries: unknown[] }
        }
        expect(JSON.stringify(visible.thread.entries)).not.toContain(titanFact)
        expect(JSON.stringify(visible.thread.entries)).not.toContain(ownerFact)
      } finally {
        page.close()
      }
    }

    await until({
      what: 'the compact command has an accepted receipt',
      check: () => role === 'Titan'
        ? compactMessage()?.received : compactReply()?.state === 'delivered',
    })

    if (role === 'Titan') {
      expect(compactMessage()?.failure).toBeUndefined()
    } else {
      expect(compactReply()?.received).toEqual(expect.any(String))
    }

    await until({
      what: 'Pi reports its smaller context before another prompt',
      check: async () => (await usage()).context?.used === 5,
    })
    expect(worker.received).toHaveLength(role === 'Titan' ? 2 : 1)
    const answeredAfterFirstCompact = worker.answered
    await send({ text: 'Continue after the first compaction' })
    await until({
      what: 'Pi answers after the first compaction',
      check: () => worker.answered === answeredAfterFirstCompact + 1,
    })
    await send({ text: '/compact [hold] Keep the project preference' })
    await until({
      what: 'the second Pi compaction starts natively',
      check: () => nativeCompactions().length === 2,
    })
    const held = await send({ text: 'Continue after the second compaction' })
    const heldId = role === 'Titan' ? held.message : held.reply.reply
    await until({
      what: 'the follow-up waits behind the running compaction',
      check: () => heldInputs().includes(heldId),
    })
    expect(worker.received).toHaveLength(role === 'Titan' ? 4 : 2)
    const answeredBeforeSecondRelease = worker.answered
    othrys.pi.release({ session: worker.id })
    await until({
      what: 'the second native Pi compaction ends',
      check: () => card().compaction?.operations.filter(operation => operation.trigger === 'manual'
        && operation.state === 'done').length === 2 && worker.answered === answeredBeforeSecondRelease + 1
        && heldInputs().length === 0,
    })
    expect(nativeCompactions()).toEqual([
      {
        session: worker.id,
        instructions: undefined,
      },
      {
        session: worker.id,
        instructions: '[hold] Keep the project preference',
      },
    ])
    expect(heldInputs()).toEqual([])
    expect(worker.received.filter(received => received.includes('Continue after the first compaction'))).toHaveLength(1)
    expect(worker.received.filter(received => received.includes('Continue after the second compaction'))).toHaveLength(1)
    expect(card().agent?.sessionId).toBe(worker.id)
    const page = await titan.page()

    const sendAutomatic = async ({ text }: { text: string }) => {
      if (role === 'Titan') {
        await titan.owner({
          args: [
            'send',
            '--queue',
            '--text',
            text,
          ],
        })

        return
      }

      await until({
        what: 'the worker finishes its turn, so the next message starts a new one',
        check: () => card().sessionActivity === 'finished',
      })
      await send({ text })
    }

    const automaticResult = async () => {
      const { thread } = await page.send({
        name: 'thread',
        args: [role === 'Titan' ? '$titan' : 'pi-compact'],
      }) as { thread: ThreadPage }
      const entries = thread.conversation ? thread.conversation.entries : thread.entries

      return {
        compactions: card().compaction?.operations.filter(operation => operation.trigger === 'auto')
          .map(operation => operation.state),
        replies: entries.filter(entry => entry.role === 'assistant').map(entry => entry.text),
      }
    }

    try {
      othrys.pi.plan({
        titan: titan.id,
        match: ({ text }) => text.includes('[auto-compact] Continue automatically once'),
        reply: 'First native automatic compaction is complete.',
      })
      await sendAutomatic({ text: '[auto-compact] Continue automatically once' })
      await expect.poll(automaticResult).toMatchObject({
        compactions: ['done'],
        replies: expect.arrayContaining(['First native automatic compaction is complete.']),
      })
      othrys.pi.plan({
        titan: titan.id,
        match: ({ text }) => text.includes('[auto-compact] Continue automatically again'),
        reply: 'Second native automatic compaction is complete.',
      })

      await sendAutomatic({ text: '[auto-compact] Continue automatically again' })

      await expect.poll(automaticResult).toMatchObject({
        compactions: [
          'done',
          'done',
        ],
        replies: expect.arrayContaining(['Second native automatic compaction is complete.']),
      })
    } finally {
      page.close()
    }
  },
)

test(
  'a failed or stopped Pi compaction clears its gate and keeps later messages usable',
  async () => {
    const titan = await othrys.titan()
    const { worker } = await titan.startTask({
      key: 'pi-compact-failure',
      harness: 'pi',
    })
    const card = () => Object.values(loadTitan({ titanId: titan.id }).state.cards)
      .find(card => card.key === 'pi-compact-failure')!
    const send = ({ text }: { text: string }) => titan.owner({
      args: [
        'send',
        '--task',
        'pi-compact-failure',
        '--text',
        text,
      ],
    })
    await send({ text: '/compact [hold] [fail]' })
    await until({
      what: 'the failing compaction starts natively',
      check: () => othrys.pi.compactions.some(compaction => compaction.session === worker.id
        && compaction.instructions === '[hold] [fail]'),
    })
    const afterFailure = await send({ text: 'Continue after the failure' })
    const failureRead = () => card().steering?.find(message =>
      message.id === afterFailure.reply.reply)?.ack
    await until({
      what: 'a follow-up is held behind the failing compaction',
      check: () => card().compaction?.inputs.some(input => input.id === afterFailure.reply.reply),
    })
    expect(worker.received).toHaveLength(1)
    othrys.pi.release({ session: worker.id })
    await until({
      what: 'Pi reports a failed native compaction and answers the held input',
      check: () => card().compaction?.operations.some(operation => operation.state === 'failed'
        && operation.error?.includes('Nothing to compact')) && worker.answered === 2
        && card().compaction?.inputs.length === 0
        && failureRead()?.outcome === 'read',
    })
    expect(worker.received).toHaveLength(2)
    expect(worker.received.filter(text => text.includes('Continue after the failure'))).toHaveLength(1)
    expect(card().compaction?.inputs).toEqual([])
    expect(failureRead()?.at).toEqual(expect.any(String))
    await send({ text: '/compact [hold]' })
    await until({
      what: 'the held compaction starts in Pi',
      check: () => othrys.pi.compactions.some(compaction => compaction.session === worker.id
        && compaction.instructions === '[hold]'),
    })
    const stopped = await send({ text: 'This held message must stop' })
    await until({
      what: 'a message is held before Stop',
      check: () => card().compaction?.inputs.some(input => input.id === stopped.reply.reply),
    })
    await titan.owner({
      args: [
        'task',
        'stop',
        'pi-compact-failure',
      ],
    })
    await until({
      what: 'Stop cancels the native compaction and clears the unread owner message',
      check: () => card().compaction?.operations.some(operation => operation.state === 'cancelled')
        && card().replies?.find(reply => reply.id === stopped.reply.reply)?.state === 'failed'
        && card().compaction?.inputs.length === 0,
    })
    expect(card().replies?.find(reply => reply.id === stopped.reply.reply)?.detail).toMatch(/stop/i)
    expect(worker.received.some(text => text.includes('This held message must stop'))).toBe(false)
    expect(card().compaction?.inputs).toEqual([])
    await send({ text: 'Continue after Stop' })
    await until({
      what: 'Stop leaves Pi usable',
      check: () => worker.answered === 3,
    })
    expect(worker.received).toHaveLength(3)
  },
)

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
          thread: {
            conversation: {
              entries: {
                kind: string
                text: string
                refusals?: number
              }[]
            }
          }
        }

        return thread.conversation.entries
      }

      const agentChanges = async () => (await conversation()).filter(entry => entry.kind === 'divider')
        .map(entry => entry.text)

      await sendToTitan({
        titan,
        text: '[fail] a synthetic Titan failure',
      })
      await until({
        what: 'the Pi Titan failure is visible after its turn ends',
        check: async () => (await conversation()).some(entry => entry.text.includes('Synthetic Pi provider failure'))
          && othrys.home().scopes[titan.id]?.queue?.chat?.working === false,
      })
      expect((await conversation()).filter(entry => entry.text.includes('Synthetic Pi provider failure')))
        .toEqual([expect.objectContaining({ refusals: 1 })])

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
      expect(await agentChanges()).toEqual([])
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
      const [
        settingsChange,
        agentChange,
        ...others
      ] = await agentChanges()
      expect(settingsChange).toMatch(/^pi:test · default model · default effort → pi:test · (Fake deep|fake\/deep) · low$/)
      expect(agentChange).toMatch(/^pi:test · (Fake deep|fake\/deep) · low → claude:test · /)
      expect(others).toEqual([])
      expect((await conversation()).filter(entry => entry.text === 'remember the codename Bluebird')).toHaveLength(1)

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
  'tool work an older Othrys copied into a Pi session as text stays in the saved chat and out of the shown one',
  async () => {
    const titan = await othrys.titan()
    const page = await titan.page()
    const ownWords = '[tool result: these are my own words]'
    const copies = [
      {
        role: 'assistant',
        text: '[tool call exec: {"command":"cat notes.md"}]',
      },
      {
        role: 'user',
        text: '[tool result: the notes]',
      },
      {
        role: 'assistant',
        text: 'The notes are short.',
      },
    ]

    try {
      await page.send({
        name: 'titan-agent',
        args: [JSON.stringify({ harness: 'pi' })],
      })
      await sendToTitan({
        titan,
        text: ownWords,
      })
      const session = await until({
        what: 'Titan answers on Pi',
        check: () => othrys.pi.sessions.find(session => session.env.OTHRYS_TITAN === titan.id
          && session.answered === 1),
      })
      const [path] = globSync(`${session.env.PI_CODING_AGENT_DIR}/sessions/**/*${session.id}*.jsonl`)
      const { timestamp } = JSON.parse(readFileSync(
        path!,
        'utf8',
      ).trim()
        .split('\n')
        .at(-1)!)
      appendFileSync(
        path!,
        copies.map((
          {
            role,
            text,
          },
          index,
        ) => `${JSON.stringify({
          type: 'message',
          id: `copied-${index}`,
          parentId: null,
          timestamp,
          message: {
            role,
            content: [
              {
                type: 'text',
                text,
              },
            ],
            api: 'imported',
            stopReason: 'stop',
          },
        })}\n`).join(''),
      )

      const shown = await until({
        what: 'the copied reply in the chat',
        check: async () => {
          const { thread } = await page.send({
            name: 'thread',
            args: ['$titan'],
          }) as {
            thread: { conversation: { entries: { text: string }[] } }
          }
          const texts = thread.conversation.entries.map(entry => entry.text)

          return texts.includes('The notes are short.') && texts
        },
      })
      expect(shown).toContain(ownWords)
      expect(shown).not.toContain(copies[0]!.text)
      expect(shown).not.toContain(copies[1]!.text)

      const { lines } = await titan.owner({
        args: [
          'titan',
          'chat',
        ],
      }) as { lines: string[] }
      expect(lines.join('\n')).toContain('[tool call exec:')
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
      text: expect.stringContaining("Pi's login to openai expired. Sign in again with `pi auth login openai`"),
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
      expect((await chat()).entries.filter(entry => entry.kind === 'tool')).toEqual([
        expect.objectContaining({
          summary: expect.objectContaining({
            tool: 'bash',
            command: 'echo synthetic',
          }),
          results: [expect.any(String)],
        }),
      ])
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

test(
  'a paused Pi worker stays paused across a restart and resumes its interrupted work once',
  async () => {
    const titan = await othrys.titan()
    const { worker } = await titan.startTask({
      key: 'pi-paused',
      harness: 'pi',
    })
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
    await titan.owner({
      args: [
        'pause',
        '--task',
        'pi-paused',
      ],
    })
    await until({
      what: 'pause closes the Pi process',
      check: () => worker.closed,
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
        '--task',
        'pi-paused',
      ],
    })

    const resumed = await until({
      what: 'Pi resumes its paused work',
      check: () => othrys.pi.sessions.find(session => session !== worker
        && session.cwd === worker.cwd && session.answered === 1),
    })
    expect(resumed.id).toBe(worker.id)
    expect(resumed.received).toHaveLength(1)
  },
)

test(
  'a Pi worker started by harness runs on the only Pi account, and a Titan without a Pi account starts none until one is named with --once',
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
