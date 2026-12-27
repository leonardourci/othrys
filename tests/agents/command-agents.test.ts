// Runs for: apps/server/accounts, apps/server/agents, apps/server/messages, apps/server/workers
import { join } from 'node:path'
import { existsSync } from 'node:fs'
import { agentSession, type AgentEnd } from '#agents/agent-session.ts'
import { inbox } from '#messages/update-queue.ts'
import type { HostedEvent } from '#agents/provider.ts'
import { beforeAll, expect, onTestFinished, test } from 'vitest'
import { startOthrys, until, type Othrys } from '../setup/othrys.ts'
import { editSettings, savedSettings } from '../setup/settings-file.ts'

let othrys: Othrys
beforeAll(async () => {
  othrys = await startOthrys({ stopGrace: 200 })
})

test(
  'a CLI configured only in settings streams, follows up, stops, resumes and shows errors',
  async () => {
    const titan = await othrys.titan()
    editSettings({
      change: ({ document }) => {
        document.dispatch.levels = {
          simple: {
            when: 'Synthetic command CLI checks',
            effort: 'medium',
            models: [
              {
                harness: 'agent',
                account: 'agent:echo',
                model: 'tiny',
              },
            ],
          },
        }
        document.global.agents = {
          echo: {
            label: 'Second CLI',
            models: ['tiny'],
            command: [
              process.execPath,
              '-e',
              `let input = ''; process.stdin.setEncoding('utf8'); process.stdin.on('data', chunk => input += chunk); process.stdin.on('end', () => {
        if (input.includes('[descendant]')) {
          require('node:child_process').spawn(process.execPath, ['-e', "process.on('SIGTERM', () => {}); console.log('Descendant ready'); setInterval(() => {}, 1000)"], {stdio:'inherit'});
          process.exit(0); return;
        }
        if (input.includes('[closed-pipes]')) {
          const child = require('node:child_process').spawn(process.execPath, ['-e', "process.on('SIGTERM', () => {}); process.send('ready'); setInterval(() => {}, 1000)"], {stdio:['ignore','ignore','ignore','ipc']});
          child.once('message', () => { console.log('Hidden descendant ready ' + child.pid); child.disconnect(); });
          setInterval(() => {}, 1000); return;
        }
        if (input.includes('[fail]')) { console.error('Second CLI synthetic failure'); process.exitCode = 2; return }
        console.log('session=' + process.argv[1] + '; ' + (input.startsWith('<othrys-worker task=') ? 'ready' : input));
        if (input.includes('[hold]')) { setInterval(() => {}, 1000) }
      })`,
              '{session}',
            ],
          },
        }
      },
    })
    let page = await titan.page()
    let hiddenChild: number | undefined
    onTestFinished(() => {
      if (hiddenChild) {
        try {
          process.kill(
            hiddenChild,
            'SIGKILL',
          )
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ESRCH') {
            throw error
          }
        }
      }
    })

    try {
      const refusedAccountEdit = await titan.ownerRefused({
        args: [
          'account',
          'set',
          'agent:echo',
          '--provider',
          'agent',
          '--folder',
          process.env.OTHRYS_HOME!,
          '--label',
          'This must not silently revert',
        ],
      })
      expect(refusedAccountEdit.code).toBe('VALIDATION_ERROR')
      const models = await page.send({
        name: 'models',
        args: [
          'agent',
          'agent:echo',
        ],
      })
      expect(models).toMatchObject({
        models: [
          {
            value: 'tiny',
            label: 'tiny',
          },
        ],
      })
      await titan.owner({
        args: [
          'task',
          'create',
          '--no-start',
          '--key',
          'second-cli',
          '--title',
          'Synthetic second CLI',
          '--folder',
          titan.folder({ name: 'second-cli' }),
          '--brief',
          'Say hello',
        ],
      })
      await titan.owner({
        args: [
          'task',
          'start',
          'second-cli',
          '--level',
          'simple',
        ],
      })
      const chat = async () => (await page.send({
        name: 'thread',
        args: ['second-cli'],
      }) as {
        thread: {
          entries: {
            text?: string
            role?: string
          }[]
        }
      }).thread
      await until({
        what: 'the configured CLI answers',
        check: async () => (await chat()).entries.some((entry: {
          text?: string
          role?: string
        }) => entry.text?.startsWith('session=')),
      })
      const first = await titan.task({ key: 'second-cli' })
      await titan.owner({
        args: [
          'send',
          '--task',
          'second-cli',
          '--text',
          '[hold] live text before Stop',
        ],
      })
      await until({
        what: 'live text from the held CLI',
        check: async () => (await chat()).entries.some((entry: {
          text?: string
          role?: string
        }) => entry.role === 'assistant' && entry.text?.includes('[hold] live text before Stop')),
      })

      for (const text of [
        'queued input one',
        'queued input two',
      ]) {
        await titan.owner({
          args: [
            'send',
            '--task',
            'second-cli',
            '--text',
            text,
          ],
        })
      }

      await titan.owner({
        args: [
          'task',
          'stop',
          'second-cli',
        ],
      })
      await titan.owner({
        args: [
          'send',
          '--task',
          'second-cli',
          '--text',
          'Follow-up after Stop',
        ],
      })
      await until({
        what: 'the follow-up answers on the same session',
        check: async () => (await chat()).entries.some((entry: {
          text?: string
          role?: string
        }) => entry.role === 'assistant' && entry.text?.includes('Follow-up after Stop')),
      })
      expect((await titan.task({ key: 'second-cli' })).worker).toBe(first.worker)
      expect((await chat()).entries.filter(entry => entry.role === 'assistant')
        .map(entry => entry.text)
        .join('\n')).not.toMatch(/queued input (one|two)|Agent exited with code null/)
      await titan.owner({
        args: [
          'send',
          '--task',
          'second-cli',
          '--text',
          '[descendant] test complete process cleanup',
        ],
      })
      await until({
        what: 'the resistant descendant starts',
        check: async () => (await chat()).entries.some(entry => entry.role === 'assistant' && entry.text?.includes('Descendant ready')),
      })
      await titan.owner({
        args: [
          'task',
          'stop',
          'second-cli',
        ],
      })
      await titan.owner({
        args: [
          'send',
          '--task',
          'second-cli',
          '--text',
          'Follow-up after descendant Stop',
        ],
      })
      await until({
        what: 'Stop clears the whole command group',
        check: async () => (await chat()).entries.some(entry => entry.role === 'assistant' && entry.text?.includes('Follow-up after descendant Stop')),
      })
      await titan.owner({
        args: [
          'send',
          '--task',
          'second-cli',
          '--text',
          '[closed-pipes] stop a child that owns no inherited pipes',
        ],
      })
      hiddenChild = await until({
        what: 'the child with redirected pipes is ready',
        check: async () => {
          const entry = (await chat()).entries.find(entry => entry.role === 'assistant' && entry.text?.includes('Hidden descendant ready'))
          const match = entry?.text?.match(/Hidden descendant ready (\d+)/)

          return match ? Number(match[1]) : undefined
        },
      })
      await titan.owner({
        args: [
          'task',
          'stop',
          'second-cli',
        ],
      })
      await until({
        what: 'Stop kills the descendant even after the parent closes its pipes',
        check: () => {
          try {
            process.kill(
              hiddenChild!,
              0,
            )

            return false
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code === 'ESRCH') {
              return true
            }

            throw error
          }
        },
      })
      page.close()
      await othrys.restart({ restored: { id: titan.id } })
      page = await titan.page()
      await titan.owner({
        args: [
          'send',
          '--task',
          'second-cli',
          '--text',
          '[fail] show my error',
        ],
      })
      await until({
        what: 'a command failure visible after restart',
        check: async () => (await chat()).entries.some((entry: {
          text?: string
          role?: string
        }) => entry.text?.includes('Second CLI synthetic failure')),
      })
      expect((await titan.task({ key: 'second-cli' })).worker).toBe(first.worker)
    } finally {
      page.close()
    }
  },
)

test(
  'adding only a command agent keeps the existing implicit agent logins',
  async () => {
    const titan = await othrys.titan()
    const saved = savedSettings()

    try {
      editSettings({
        change: ({ document }) => {
          document.accounts = {}
          delete document.dispatch.main
          document.dispatch.rules = {}
          document.dispatch.default = [
            {
              harness: 'agent',
              account: 'agent:echo',
              model: 'tiny',
            },
          ]
          document.global.agents = {
            echo: {
              label: 'Echo',
              command: [
                process.execPath,
                '-e',
                "console.log('hello')",
              ],
              models: ['tiny'],
            },
          }
        },
      })
      const listed = await titan.owner({
        args: [
          'account',
          'list',
        ],
      })
      expect(listed.accounts).toMatchObject({
        'agent:echo': { provider: 'agent' },
        'claude:default': {
          provider: 'claude',
          folder: process.env.CLAUDE_CONFIG_DIR,
        },
        'codex:default': {
          provider: 'codex',
          folder: process.env.CODEX_HOME,
        },
        'pi:default': {
          provider: 'pi',
          folder: process.env.PI_CODING_AGENT_DIR,
        },
      })
      const created = await othrys.titan()
      const shown = await created.owner({
        args: [
          'titan',
          'show',
        ],
      })
      expect(shown.titan.titan.agent).toMatchObject({
        harness: 'agent',
        account: 'agent:echo',
      })
    } finally {
      editSettings({
        change: ({ document }) => Object.assign(
          document,
          saved,
        ),
      })
    }
  },
)

test(
  'Stop cancels an input observed while the next driver read is still prefetched',
  async () => {
    const input = inbox()
    const sent: string[] = []
    const events: HostedEvent[] = []
    let finish: ({ end }: { end: AgentEnd }) => void = () => {}
    let stopping: Promise<void> | undefined
    const session = agentSession({
      driver: {
        id: 'prefetch-test',
        async set() {},
        close() {},
        async interrupt() {
          finish({ end: { status: 'interrupted' } })
        },
        async send({
          input,
          accepted,
        }) {
          sent.push(input.id); accepted()

          return input.id === 'first' ? await new Promise<AgentEnd>(resolve => {
            finish = ({ end }) => resolve(end)
          }) : { status: 'completed' }
        },
      },
    })

    const messages = async function* () {
      for await (const message of input) {
        yield {
          id: message.id!,
          text: message.text,
          images: [],
        }
      }
    }

    const reading = (async () => {
      for await (const event of session.run({
        input: messages(),
        observe: ({ event }) => {
          if (typeof event === 'object' && event.type === 'input' && event.receipt.inputId === 'queued' && event.receipt.phase === 'queued') {
            stopping = session.interrupt({ cancelQueued: true })
          }
        },
      })) {
        events.push(event)
      }
    })()

    try {
      input.push({
        id: 'first',
        text: 'held turn',
      })
      await until({
        what: 'the first command accepts input',
        check: () => sent.length === 1,
      })
      input.push({
        id: 'queued',
        text: 'must never run after Stop',
      })
      await until({
        what: 'the interrupted command settles',
        check: () => session.snapshot().outcome?.status === 'interrupted',
      })
      await stopping
      expect(sent).toEqual(['first'])
      expect(events).toContainEqual(expect.objectContaining({
        type: 'input',
        receipt: expect.objectContaining({
          inputId: 'queued',
          phase: 'refused',
          stopped: true,
        }),
      }))
    } finally {
      input.end(); session.close(); await reading
    }
  },
)

test(
  'a command agent whose folder is not there yet still starts',
  async () => {
    const titan = await othrys.titan()
    editSettings({
      change: ({ document }) => {
        document.global.agents = {
          ...document.global.agents,
          fresh: {
            label: 'Fresh CLI',
            models: ['tiny'],
            command: [
              process.execPath,
              '-e',
              'process.stdin.resume(); process.stdin.on(\'end\', () => console.log(\'ready\'))',
            ],
          },
        }
      },
    })
    const folder = join(
      process.env.OTHRYS_HOME!,
      'agents',
      'fresh',
    )
    expect(existsSync(folder)).toBe(false)

    await titan.owner({
      args: [
        'task',
        'create',
        '--title',
        'Fresh command agent',
        '--key',
        'fresh-agent',
        '--folder',
        titan.folder({ name: 'fresh-agent' }),
        '--account',
        'agent:fresh',
        '--model',
        'tiny',
      ],
    })
    await until({
      what: 'the command agent to answer from its new folder',
      check: async () => (await titan.owner({
        args: [
          'task',
          'chat',
          'fresh-agent',
        ],
      })).thread.entries.some((entry: { text: string }) => entry.text.trim() === 'ready'),
    })
    expect(existsSync(folder)).toBe(true)
  },
)

test(
  'Stop before an agent confirms input records a cancelled input without an acceptance error',
  async () => {
    const input = inbox()
    const events: HostedEvent[] = []
    let stop = () => {}
    let sent = false
    const session = agentSession({
      driver: {
        id: 'stop-before-confirmation',
        async set() {},
        close() {},
        async interrupt() {
          stop()
        },
        send() {
          return new Promise<AgentEnd>(resolve => {
            stop = () => resolve({ status: 'interrupted' })
            sent = true
          })
        },
      },
    })

    const messages = async function* () {
      for await (const message of input) {
        yield {
          id: message.id!,
          text: message.text,
          images: [],
        }
      }
    }

    const reading = (async () => {
      for await (const event of session.run({ input: messages() })) {
        events.push(event)
      }
    })()
    onTestFinished(async () => {
      input.end(); session.close(); await reading
    })
    input.push({
      id: 'unconfirmed',
      text: 'Stop before acknowledgement',
    })
    await until({
      what: 'the input to reach the agent driver',
      check: () => sent,
    })
    await session.interrupt({ cancelQueued: true })
    const refused = events.find(event => typeof event === 'object' && event.type === 'input' && event.receipt.phase === 'refused')
    expect(refused).toEqual({
      type: 'input',
      receipt: {
        inputId: 'unconfirmed',
        phase: 'refused',
        stopped: true,
      },
    })
  },
)
