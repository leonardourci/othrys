import { beforeAll, expect, test } from 'vitest'
import { startOthrys, until, type Othrys } from './setup/othrys.ts'
import { editSettings } from './setup/settings-file.ts'

let othrys: Othrys
beforeAll(async () => {
  othrys = await startOthrys()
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

    try {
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
