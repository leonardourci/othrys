// Runs for: apps/server/accounts, apps/server/agents, apps/server/messages, apps/server/tasks, apps/server/workers, apps/web/src/tasks
// Holds: what a card says while its worker does not work: what it waits for and until when, also when that time is over, what blocks it, finished, idle, and who or what stopped it; red only for what went wrong.
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { othrysHome } from '#store/paths.ts'
import { beforeAll, expect, test } from 'vitest'
import { startOthrys, until, type Othrys, type Titan } from '../setup/othrys.ts'
import { workerLine } from '../setup/worker-log.ts'
import { openTitan } from '../setup/browser/page.ts'
import { filterCards } from '#web-tasks/view.ts'

let othrys: Othrys

beforeAll(async () => {
  othrys = await startOthrys()
})

async function plannedWorker({
  titan,
  key,
  plan,
}: {
  titan: Titan
  key: string
  plan: Partial<Parameters<Othrys['claude']['plan']>[0]>
}) {
  const folder = titan.folder({ name: key })
  await titan.owner({
    args: [
      'task',
      'create',
      '--no-start',
      '--title',
      `Task ${key}`,
      '--key',
      key,
      '--folder',
      folder,
      '--brief',
      `Brief for ${key}`,
    ],
  })
  othrys.claude.plan({
    titan: titan.id,
    match: ({ text }) => text.includes(`Brief for ${key}`),
    ...plan,
  })
  await titan.owner({
    args: [
      'task',
      'start',
      key,
    ],
  })
  const worker = await titan.agent({ cwd: folder })
  await until({
    what: `${key}'s turn to start`,
    check: () => worker.received.length === 1,
  })
}

test(
  'a card whose worker does not work says what it waits for and until when, what blocks it, that it is finished, or what stopped it',
  async () => {
    const titan = await othrys.titan()
    const lines = {
      waits: 'waiting: the laptop until 2099-12-31T12:00:00Z',
      late: 'waiting: the release until 2026-01-15T12:00:00Z',
      asks: 'waiting: Titan: which of the two names',
      owner: 'waiting: owner: approve the design',
      literal: 'waiting: you',
      blocked: 'blocked: no access to the shop',
      finished: 'done: the list loads as people scroll',
      noted: 'waiting: the build',
    }

    for (const [
      key,
      line,
    ] of Object.entries(lines)) {
      await titan.startTask({ key })
      await workerLine({
        titan,
        key,
        line,
      })
    }

    await workerLine({
      titan,
      key: 'noted',
      line: 'note: the build is through',
    })
    await plannedWorker({
      titan,
      key: 'failed',
      plan: { claudeTurnError: 'API Error: 529 Overloaded' },
    })
    await plannedWorker({
      titan,
      key: 'owner-stops',
      plan: { hold: true },
    })
    await plannedWorker({
      titan,
      key: 'titan-stops',
      plan: { hold: true },
    })
    const session = await titan.chat({ text: 'Stop one of them' })
    await titan.owner({
      args: [
        'task',
        'stop',
        'owner-stops',
      ],
    })
    await titan.as({ session }).run({
      args: [
        'task',
        'stop',
        'titan-stops',
      ],
    })

    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
    })

    const badge = async ({ key }: { key: string }) => {
      const { id } = await titan.task({ key })

      return page.locator(`[data-task="${id}"] .agent-activity`).first()
    }

    const words = {
      waits: 'Waiting · the laptop, Dec 31',
      late: 'Waiting · the release, late Jan 15',
      asks: 'Waiting · Titan',
      owner: 'Waiting · you',
      literal: 'Waiting · you',
      blocked: 'Blocked · no access to the shop',
      finished: 'Finished',
      noted: 'Idle',
      failed: 'Stopped · API Error: 529 Overloaded',
      'owner-stops': 'Stopped · by you',
      'titan-stops': 'Stopped · by Titan',
    }
    const tones: Record<string, string> = {
      waits: 'slate',
      late: 'slate',
      asks: 'slate',
      owner: 'gold',
      literal: 'slate',
      blocked: 'red',
      finished: 'green',
      noted: 'muted',
      failed: 'red',
      'owner-stops': 'muted',
      'titan-stops': 'muted',
    }

    for (const theme of [
      'light',
      'dark',
    ]) {
      await page.evaluate(
        theme => document.documentElement.setAttribute(
          'data-theme',
          theme,
        ),
        theme,
      )
      const colors = await page.evaluate(() => {
        const probe = document.createElement('i')
        document.body.append(probe)
        const colors: Record<string, string> = {}

        for (const tone of [
          'slate',
          'gold',
          'red',
          'green',
          'muted',
        ]) {
          probe.className = `text-${tone}`
          colors[tone] = getComputedStyle(probe).color
        }

        probe.remove()

        return colors
      })

      for (const [
        key,
        text,
      ] of Object.entries(words)) {
        const shown = await badge({ key })
        await until({
          what: `${key} to read ${text}`,
          check: async () => await shown.textContent() === text,
        })
        const colorsShown = await shown.evaluate(element => [
          element,
          ...element.querySelectorAll('.activity-text span'),
        ].map(
          part => getComputedStyle(part).color,
        ))
        expect(
          colorsShown,
          `${text} uses ${tones[key]} throughout in ${theme}`,
        ).toEqual(colorsShown.map(() => colors[tones[key]!]))
      }

      const pictures = join(
        othrysHome(),
        'screenshots',
      )
      mkdirSync(
        pictures,
        { recursive: true },
      )
      await (await badge({ key: 'failed' })).screenshot({
        path: join(
          pictures,
          `failed-turn-reason-${theme}.png`,
        ),
      })
    }

    const { state } = othrys.home().scopes[titan.id]!
    expect(filterCards({
      state: {
        ...state,
        eventIds: {},
      },
      query: 'stopped by titan',
    }).map(card => card.key)).toEqual(['titan-stops'])

    await titan.owner({
      args: [
        'reply',
        'finished',
        '--text',
        'And one more thing',
      ],
    })
    const again = await badge({ key: 'finished' })
    await until({
      what: 'an old report to go when a newer turn ended without one',
      check: async () => await again.textContent() === 'Idle',
    })
  },
)
