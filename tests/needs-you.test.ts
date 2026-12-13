import { appendFileSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeAll, expect, test } from 'vitest'
import { loadTitan } from '#core/store.ts'
import { createTaskFiles } from '#store/file-home.ts'
import type { LogFact } from '#store/log.ts'
import { startOthrys, until, type Othrys } from './setup/othrys.ts'

let app: Othrys

beforeAll(async () => {
  app = await startOthrys()
})

test(
  'worker needs-you is a status cleared by the next instruction, across restart',
  async () => {
    const titan = await app.titan()
    const { worker } = await titan.startTask({ key: 'worker-status' })
    const task = await titan.task({ key: 'worker-status' })
    const path = join(
      worker.env.OTHRYS_TASK_DIR!,
      'worker.log',
    )
    appendFileSync(
      path,
      'needs-you: Which input should I use?\n',
    )

    await until({
      what: 'plain worker needs-you status',
      check: () => loadTitan({ titanId: titan.id }).state.cards[task.id]?.needsYou?.text === 'Which input should I use?',
    })
    const card = loadTitan({ titanId: titan.id }).state.cards[task.id]!
    expect(card).not.toHaveProperty('asks')
    appendFileSync(
      path,
      'note: Independent work finished\n',
    )
    await until({
      what: 'independent note',
      check: () => loadTitan({ titanId: titan.id }).state.cards[task.id]?.workerLog?.latest.text === 'Independent work finished',
    })
    expect(loadTitan({ titanId: titan.id }).state.cards[task.id]?.needsYou?.text).toBe('Which input should I use?')

    await app.restart({})
    expect(loadTitan({ titanId: titan.id }).state.cards[task.id]?.needsYou?.text).toBe('Which input should I use?')
    await titan.owner({
      args: [
        'send',
        '--task',
        task.id,
        '--text',
        'Use the saved input',
      ],
    })
    expect(loadTitan({ titanId: titan.id }).state.cards[task.id]?.needsYou).toBeFalsy()
    await app.restart({})
    expect(loadTitan({ titanId: titan.id }).state.cards[task.id]?.needsYou).toBeFalsy()
  },
)

test(
  'Titan messages to the owner need a reply until the owner replies on the card or Titan follows up',
  async () => {
    const titan = await app.titan()
    const { worker } = await titan.startTask({ key: 'owner-status' })
    const task = await titan.task({ key: 'owner-status' })
    const caller = titan.as({ session: worker })
    const send = ({ text }: { text: string }) => titan.owner({
      args: [
        'send',
        '--task',
        task.id,
        '--to-owner',
        '--actor',
        'titan',
        '--text',
        text,
      ],
    })

    await send({ text: 'Which result do you prefer?' })
    expect(loadTitan({ titanId: titan.id }).state.cards[task.id]?.needsYou).toMatchObject({
      audience: 'owner',
      text: 'Which result do you prefer?',
    })
    expect(worker.received.some(text => text.includes('Which result do you prefer?'))).toBe(false)
    await app.restart({})
    expect(loadTitan({ titanId: titan.id }).state.cards[task.id]?.needsYou?.text).toBe('Which result do you prefer?')
    await titan.owner({
      args: [
        'titan',
        'send',
        '--task',
        task.id,
        '--text',
        'Keep the first result',
      ],
    })
    expect(loadTitan({ titanId: titan.id }).state.cards[task.id]?.needsYou).toBeFalsy()
    await send({ text: 'Keep investigating?' })
    await titan.owner({
      args: [
        'send',
        '--task',
        task.id,
        '--text',
        'Continue with the saved scope',
        '--actor',
        'titan',
        '--needs-reply',
      ],
    })
    const state = loadTitan({ titanId: titan.id }).state
    expect(state.cards[task.id]?.needsYou).toBeFalsy()
    expect(state.cards[task.id]?.steering?.at(-1)?.awaiting).toBeDefined()
    const refused = await caller.refused({
      args: [
        'send',
        '--task',
        task.id,
        '--to-owner',
        '--text',
        'Worker cannot address owner',
      ],
    })
    expect(refused.status).not.toBe(0)
  },
)

test(
  'old question and permission log patches load as unanswered owner messages without rewriting history',
  async () => {
    const titan = await app.titan()
    const fixture = JSON.parse(readFileSync(
      join(
        import.meta.dirname,
        'setup/fixtures/legacy-questions.json',
      ),
      'utf8',
    )) as LogFact[]
    let original = ''
    const path = join(
      process.env.OTHRYS_HOME!,
      'titans',
      titan.id,
      'tasks',
      'legacy-decisions',
      'task.log',
    )
    await app.restart({
      whileStopped: () => {
        createTaskFiles({
          home: process.env.OTHRYS_HOME!,
          titan: titan.id,
          task: 'legacy-decisions',
          entries: fixture,
        })
        original = readFileSync(
          path,
          'utf8',
        )
      },
    })
    const loaded = loadTitan({ titanId: titan.id }).state
    const card = loaded.cards['legacy-decisions']!
    expect(card).not.toHaveProperty('asks')
    expect(card).not.toHaveProperty('permissions')
    expect(card.attention).toEqual([])
    expect(card.needsYou).toMatchObject({
      audience: 'owner',
      text: 'Which input?',
      actor: 'worker:archived',
    })
    const migrated = loaded.titanMessages?.filter(message =>
      message.task === card.id && message.toOwner)
    expect(migrated?.map(message => message.text)).toEqual([
      'May I land this result?',
      'Which input?',
    ])
    const updates = await titan.owner({
      args: [
        'task',
        'updates',
        card.id,
      ],
    })
    expect(updates.events.filter((event: { type: string }) => event.type === 'titan.message')
      .map((event: { data: { text: string } }) => event.data.text)).toEqual([
      'Which input?',
      'May I land this result?',
    ])
    expect(readFileSync(
      path,
      'utf8',
    )).toBe(original)
    await titan.owner({
      args: [
        'titan',
        'send',
        '--task',
        card.id,
        '--text',
        'Use the first input and keep the result',
      ],
    })
    await app.restart({})
    expect(loadTitan({ titanId: titan.id }).state.cards[card.id]?.needsYou).toBeFalsy()
    expect(readFileSync(
      path,
      'utf8',
    )).toContain(original)
  },
)
