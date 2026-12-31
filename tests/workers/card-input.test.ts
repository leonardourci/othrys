// Runs for: apps/server/projects, apps/server/routine-helper, apps/server/cli, apps/server/accounts, apps/server/agents, apps/server/messages, apps/server/tasks, apps/server/titan, apps/server/workers, apps/web/src/tasks
// Holds: sending from a card straight to its worker, interrupting sends and harness or model changes, Stop, retries and restart recovery.
import { appendFileSync, writeFileSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { prepareWorkerLogFile } from '../setup/worker-log.ts'
import { beforeAll, expect, onTestFinished, test } from 'vitest'
import { nativeHome } from '#store/native-home.ts'
import { loadTitan } from '#store/store.ts'
import { askHost } from '#app/server-state.ts'
import { git } from '../setup/upgrade.ts'
import { createProject } from '../setup/projects.ts'
import { taskFolder } from '../setup/task-folder.ts'
import { columnOf } from '../setup/settings-file.ts'
import { startOthrys, until, othrys as installedCli, parsed, type Othrys } from '../setup/othrys.ts'

const MODEL_SEND = '5f8d0a42-7c6e-4a3d-9b94-8e0f2a3c4d56'

let othrys: Othrys

beforeAll(async () => {
  othrys = await startOthrys()
})

test(
  'a running Claude worker accepts sonnet without reading an unavailable model catalog',
  async () => {
    const titan = await othrys.titan()
    const folder = titan.folder({ name: 'offline-model-worker' })
    const login = titan.folder({ name: 'offline-model-login' })
    await titan.owner({
      args: [
        'account',
        'set',
        'claude:offline-model',
        '--provider',
        'claude',
        '--folder',
        login,
      ],
    })
    await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--key',
        'offline-model',
        '--title',
        'Offline catalog',
        '--folder',
        folder,
      ],
    })
    await titan.owner({
      args: [
        'task',
        'start',
        'offline-model',
        '--harness',
        'claude',
        '--account',
        'claude:offline-model',
      ],
    })
    const worker = await titan.agent({ cwd: folder })
    await until({
      what: 'the offline-catalog worker finishes its first turn',
      check: () => worker.answered === 1,
    })
    const previousFailure = othrys.claude.models.failure
    othrys.claude.models.failure = 'Model catalog is offline'
    onTestFinished(() => {
      othrys.claude.models.failure = previousFailure
    })
    const setModel = ({ value }: { value: string }) => askHost({
      titanId: titan.id,
      body: {
        action: 'set',
        card: 'offline-model',
        setting: 'model',
        value,
        actor: 'cli',
      },
    })
    await expect(setModel({ value: 'unlisted-model' })).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
      message: 'model cannot be unlisted-model',
    })
    await setModel({ value: 'sonnet' })
    expect(worker.model).toBe('sonnet')
  },
)

test(
  'a card send starts one worker directly and retries preserve its receipt',
  async () => {
    const titan = await othrys.titan()
    const folder = titan.folder({ name: 'quick-worker' })
    await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--key',
        'quick',
        '--title',
        'Quick fix',
        '--folder',
        folder,
      ],
    })
    await titan.owner({
      args: [
        'task',
        'hide',
        'quick',
      ],
    })
    const args = [
      'task',
      'send',
      'quick',
      '--text',
      'Fix the missing export',
      '--harness',
      'claude',
      '--event-id',
      'direct-start',
    ]
    const sent = await titan.owner({ args })
    expect(sent).toMatchObject({ state: 'queued' })
    expect(sent.notices).toContainEqual(expect.objectContaining({
      task: (await titan.task({ key: 'quick' })).id,
      reason: expect.stringContaining('hidden'),
    }))
    const worker = await titan.agent({ cwd: folder })
    await until({
      what: 'direct start reaches the worker',
      check: () => worker.answered === 1,
    })
    expect(worker.received[0]).toContain('Fix the missing export')
    expect(othrys.claude.sessions.filter(session => session.cwd === folder)).toHaveLength(1)
    expect(await titan.owner({ args })).toMatchObject({ state: 'delivered' })
    expect(worker.received).toHaveLength(1)
    const page = await titan.page()

    try {
      expect(await page.send({
        name: 'thread',
        args: ['quick'],
      })).toMatchObject({
        type: 'receipt',
        thread: { card: (await titan.task({ key: 'quick' })).id },
      })
    } finally {
      page.close()
    }

    const { thread } = await titan.owner({
      args: [
        'task',
        'chat',
        'quick',
      ],
    })
    expect(thread.entries).toContainEqual(expect.objectContaining({
      text: 'Fix the missing export',
      receipt: 'delivered',
    }))
    expect((await titan.owner({
      args: [
        'titan',
        'messages',
      ],
    })).messages).toBe('none: no messages after seq 0')
  },
)

test(
  'a harness switch interrupts the live turn and carries its recorded conversation',
  async () => {
    const titan = await othrys.titan()
    const {
      folder,
      worker,
    } = await titan.startTask({ key: 'switch' })
    const held = othrys.claude.plan({
      titan: titan.id,
      hold: true,
      partial: 'Finishing the current change',
      reply: 'The parser now rejects an empty input',
    })
    onTestFinished(() => held.release())
    await titan.owner({
      args: [
        'task',
        'send',
        'switch',
        '--harness',
        'claude',
        '--text',
        'Finish the current change',
      ],
    })
    await until({
      what: 'the current turn is held',
      check: () => worker.received.length === 2,
    })
    const task = await titan.task({ key: 'switch' })
    const log = prepareWorkerLogFile({ taskId: task.id })
    const reportWaiting = () => appendFileSync(
      log,
      'waiting: Waiting for the next owner instruction\n',
    )
    othrys.codex.plan({
      titan: titan.id,
      match: ({ text }) => text.includes('Continue with the regression fix'),
      beforeStop: reportWaiting,
    })
    const args = [
      'task',
      'send',
      'switch',
      '--text',
      'Continue with the regression fix',
      '--harness',
      'codex',
      '--event-id',
      'switch-next',
    ]
    await titan.owner({ args })
    await until({
      what: 'the next harness starts without releasing the old turn',
      check: () => othrys.codex.sessions.some(session =>
        session.cwd === folder && session.answered === 1),
    })
    const next = othrys.codex.sessions.find(session => session.cwd === folder)!
    const previous = loadTitan({ titanId: titan.id }).state.sessions?.[`claude-code:${worker.id}`]
    expect(next.received[0]).toContain(`Continue the work of the previous session "claude-code:${worker.id}".`)
    expect(previous?.agent.transcriptPath).toEqual(expect.any(String))
    expect(next.received[0]).toContain(`Its transcript ${JSON.stringify(previous?.agent.transcriptPath)} can be very long: look there only for what is still missing, newest part first`)
    expect(next.received[0]).toContain('task.log')
    expect(next.received[0]).not.toContain('othrys task chat')
    expect(next.received[0]).toContain('Continue with the regression fix')
    const currentThread = await titan.owner({
      args: [
        'task',
        'chat',
        'switch',
      ],
    })
    expect(currentThread.thread.entries).toContainEqual(expect.objectContaining({
      text: 'Recorded reply.',
    }))

    const selected = await titan.owner({
      args: [
        'task',
        'chat',
        'switch',
        '--session',
        `codex:${next.id}`,
      ],
    })
    expect(selected.thread.entries).not.toContainEqual(expect.objectContaining({
      text: 'Recorded reply.',
      session: `claude-code:${worker.id}`,
    }))
    expect(selected.thread.entries).toContainEqual(expect.objectContaining({
      text: 'Recorded reply.',
      session: `codex:${next.id}`,
    }))
    expect(next.cwd).toBe(folder)
    expect(worker.closed).toBe(true)
    expect(next.id).not.toBe(worker.id)
    expect((await titan.as({ session: worker }).refused({
      args: [
        'task',
        'inbox',
        'read',
        task.id,
      ],
    })).code).toBe('STALE_CLAIM')
    expect((await titan.as({ session: next }).run({
      args: [
        'task',
        'inbox',
        'read',
        task.id,
      ],
    })).pending).toBe(0)
    expect(await titan.owner({ args })).toMatchObject({ state: 'delivered' })
    expect(othrys.codex.sessions.filter(session => session.cwd === folder)).toHaveLength(1)
    othrys.codex.plan({
      titan: titan.id,
      match: ({ text }) => text.includes('Continue from the idle session'),
      beforeStop: reportWaiting,
    })
    await titan.owner({
      args: [
        'task',
        'send',
        'switch',
        '--harness',
        'codex',
        '--model',
        'gpt-6-luna',
        '--text',
        'Continue from the idle session',
      ],
    })
    await until({
      what: 'the idle Codex session to take its next input',
      check: () => next.answered === 2,
    })
    expect(next.received[1]).toContain('Continue from the idle session')
    expect(othrys.codex.sessions.filter(session => session.cwd === folder)).toHaveLength(1)
  },
)

test(
  'same-harness model changes interrupt the turn and keep the session, and the card send reaches it under the owner\'s id',
  async () => {
    const titan = await othrys.titan()
    const {
      folder,
      worker,
    } = await titan.startTask({ key: 'model' })
    const held = othrys.claude.plan({
      titan: titan.id,
      hold: true,
    })
    onTestFinished(() => held.release())
    await titan.owner({
      args: [
        'task',
        'send',
        'model',
        '--harness',
        'claude',
        '--text',
        'Finish the current change',
      ],
    })
    await until({
      what: 'the current turn is held',
      check: () => worker.received.length === 2,
    })
    await titan.owner({
      args: [
        'task',
        'send',
        'model',
        '--text',
        'Check the new model',
        '--harness',
        'claude',
        '--model',
        'sonnet',
        '--effort',
        'high',
        '--event-id',
        MODEL_SEND,
      ],
    })
    await until({
      what: 'the same session receives its next turn',
      check: () => worker.answered === 3,
    })
    expect(worker.model).toBe('sonnet')
    expect(worker.received[2]).toContain('Check the new model')
    expect(worker.uuids[2]).toBe(MODEL_SEND)
    expect(othrys.claude.sessions.filter(session => session.cwd === folder)).toHaveLength(1)
    await titan.owner({
      args: [
        'task',
        'send',
        'model',
        '--text',
        'Change the idle model',
        '--harness',
        'claude',
        '--model',
        'opus',
      ],
    })
    await until({
      what: 'the idle session to take its new model',
      check: () => worker.answered === 4,
    })
    expect(worker.model).toBe('opus')
    expect(othrys.claude.sessions.filter(session => session.cwd === folder)).toHaveLength(1)
    await othrys.restart({ restored: titan })
    const { task } = await titan.owner({
      args: [
        'task',
        'show',
        'model',
        '--full',
      ],
    })
    expect(task.settings).toMatchObject({
      model: 'opus',
      effort: 'high',
    })
    await titan.owner({
      args: [
        'task',
        'send',
        'model',
        '--text',
        'Continue with the chosen model',
        '--harness',
        'claude',
      ],
    })
    const resumed = await until({
      what: 'the restarted worker receives the follow-up',
      check: () => othrys.claude.sessions.find(session => session.cwd === folder && session.received.some(text => text.includes('Continue with the chosen model'))),
    })
    expect(resumed.model).toBe('opus')
  },
)

test(
  'creating and sending a project task makes its normal repository copy once',
  async () => {
    const titan = await othrys.titan()
    const repository = titan.folder({ name: 'direct-project' })
    git({
      cwd: repository,
      args: [
        'init',
        '-q',
        '-b',
        'main',
      ],
    })
    git({
      cwd: repository,
      args: [
        'commit',
        '-q',
        '--allow-empty',
        '-m',
        'Initial project',
      ],
    })
    await titan.owner({
      args: [
        'project',
        'add',
        repository,
      ],
    })
    const args = [
      'task',
      'create',
      '--key',
      'direct-project',
      '--title',
      'Inspect the parser',
      '--project',
      repository,
      '--ask',
      'Find the parser failure',
      '--start',
      '--harness',
      'claude',
      '--event-id',
      'create-and-send',
    ]
    const created = await titan.owner({ args })
    const worker = await until({
      what: 'the task has its own worker',
      check: () => othrys.claude.sessions.find(session =>
        session.env.OTHRYS_ACTOR === `worker:${created.card.id}`
        && session.answered === 1),
    })
    const { task: current } = await titan.owner({
      args: [
        'task',
        'show',
        'direct-project',
        '--full',
      ],
    })
    expect(worker).toBeDefined()
    expect(worker!.cwd).not.toBe(repository)
    expect(worker!.received[0]).toContain('Find the parser failure')
    const repeated = await titan.owner({ args })
    expect(repeated.card.id).toBe(created.card.id)
    expect(current.project).toBe(columnOf({ path: repository }))
    expect(othrys.claude.sessions.filter(session => session.cwd === worker!.cwd)).toHaveLength(1)
  },
)

test(
  'a Send after Stop changes harness immediately',
  async () => {
    const titan = await othrys.titan()
    const {
      folder,
      worker,
    } = await titan.startTask({ key: 'stop-switch' })
    const held = othrys.claude.plan({
      titan: titan.id,
      hold: true,
    })
    onTestFinished(() => held.release())
    await titan.owner({
      args: [
        'task',
        'send',
        'stop-switch',
        '--harness',
        'claude',
        '--text',
        'Keep working until stopped',
      ],
    })
    await until({
      what: 'a live turn before Stop',
      check: () => worker.received.length === 2,
    })
    await titan.owner({
      args: [
        'task',
        'stop',
        'stop-switch',
      ],
    })
    expect(othrys.codex.sessions.filter(session => session.cwd === folder)).toHaveLength(0)
    const task = await titan.task({ key: 'stop-switch' })
    const log = prepareWorkerLogFile({ taskId: task.id })
    othrys.codex.plan({
      titan: titan.id,
      match: ({ text }) => text.includes('Start the new harness now'),
      beforeStop: () => appendFileSync(
        log,
        'waiting: Waiting for the next owner instruction\n',
      ),
    })
    await titan.owner({
      args: [
        'task',
        'send',
        'stop-switch',
        '--text',
        'Start the new harness now',
        '--harness',
        'codex',
        '--event-id',
        'after-stop',
      ],
    })
    await until({
      what: 'the next Send starts the chosen harness',
      check: () => othrys.codex.sessions.some(session =>
        session.cwd === folder && session.answered === 1),
    })
  },
)

test(
  'a refused direct start retries once after its account is configured',
  async () => {
    const titan = await othrys.titan()
    const folder = titan.folder({ name: 'retry-start' })
    const login = titan.folder({ name: 'later-login' })
    await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--key',
        'retry',
        '--title',
        'Retry direct start',
        '--folder',
        folder,
      ],
    })
    const args = [
      'task',
      'send',
      'retry',
      '--text',
      'Start when this login is configured',
      '--harness',
      'claude',
      '--account',
      'claude:later',
      '--event-id',
      'retry-start',
    ]
    expect(await titan.ownerRefused({ args })).toMatchObject({
      code: 'NO_ACCOUNTS',
      error: expect.stringContaining('account claude:later is not registered for claude'),
    })
    expect(othrys.claude.sessions.filter(session => session.cwd === folder)).toHaveLength(0)
    await titan.owner({
      args: [
        'account',
        'set',
        'claude:later',
        '--provider',
        'claude',
        '--folder',
        login,
      ],
    })
    await titan.owner({ args })
    const worker = await titan.agent({ cwd: folder })
    await until({
      what: 'the same message starts after the account is configured',
      check: () => worker.answered === 1,
    })
    expect(worker.received[0]).toContain('Start when this login is configured')
    expect(await titan.owner({ args })).toMatchObject({ state: 'delivered' })
    expect(othrys.claude.sessions.filter(session => session.cwd === folder)).toHaveLength(1)
  },
)

test(
  'a delivered harness switch survives an Othrys restart without a second launch',
  async () => {
    const titan = await othrys.titan()
    const {
      folder,
      worker,
    } = await titan.startTask({ key: 'restart-switch' })
    const held = othrys.claude.plan({
      titan: titan.id,
      hold: true,
    })
    onTestFinished(() => held.release())
    await titan.owner({
      args: [
        'task',
        'send',
        'restart-switch',
        '--harness',
        'claude',
        '--text',
        'Finish this turn before switching',
      ],
    })
    await until({
      what: 'a live turn before restart',
      check: () => worker.received.length === 2,
    })
    const args = [
      'task',
      'send',
      'restart-switch',
      '--text',
      'Continue on Codex after restart',
      '--harness',
      'codex',
      '--event-id',
      'restart-switch',
    ]
    const task = await titan.task({ key: 'restart-switch' })
    const log = prepareWorkerLogFile({ taskId: task.id })
    othrys.codex.plan({
      titan: titan.id,
      match: ({ text }) => text.includes('Continue on Codex after restart'),
      beforeStop: () => appendFileSync(
        log,
        'waiting: Waiting for the next owner instruction\n',
      ),
    })
    await titan.owner({ args })
    await until({
      what: 'the switch to finish before restart',
      check: () => othrys.codex.sessions.some(session =>
        session.cwd === folder && session.answered === 1),
    })
    await othrys.restart({
      restored: titan,
      whileStopped: () => held.release(),
    })
    expect(await titan.owner({ args })).toMatchObject({ state: 'delivered' })
    await titan.owner({
      args: [
        'task',
        'send',
        'restart-switch',
        '--harness',
        'codex',
        '--text',
        'Continue once more',
      ],
    })
    const codex = () => othrys.codex.sessions.filter(session => session.cwd === folder)
    const heard = ({ text }: { text: string }) => codex().flatMap(session => session.received)
      .filter(received => received.includes(text))
    await until({
      what: 'the next message to reach the new harness',
      check: () => heard({ text: 'Continue once more' }).length > 0,
    })
    expect(heard({ text: 'Continue once more' })).toHaveLength(1)
    expect(heard({ text: 'Continue on Codex after restart' })).toHaveLength(1)
    expect(codex()).toHaveLength(2)
    expect(new Set(codex().map(session => session.id)).size).toBe(1)
  },
)

test(
  'a message its agent answered just before a stop still counts as delivered after the next start',
  async () => {
    const titan = await othrys.titan()
    const { worker } = await titan.startTask({
      key: 'answered-at-stop',
      harness: 'codex',
    })
    const launched = worker.answered
    const text = 'Answered just before the stop'
    const writes = Promise.withResolvers<void>()
    onTestFinished(() => writes.resolve())
    othrys.codex.plan({
      titan: titan.id,
      match: ({ text: received }) => {
        const taken = received.includes(text)

        if (taken) {
          void nativeHome().run({ fn: () => writes.promise })
        }

        return taken
      },
    })
    const args = [
      'task',
      'send',
      'answered-at-stop',
      '--text',
      text,
      '--harness',
      'codex',
      '--event-id',
      'answered-at-stop',
    ]
    await titan.owner({ args })
    await until({
      what: 'the agent to answer before Othrys can save anything about it',
      check: () => worker.answered > launched,
    })
    const restarting = othrys.restart({ restored: titan })
    await until({
      what: 'Othrys to close the agent session',
      check: () => worker.closed,
    })
    writes.resolve()
    await restarting
    expect(await titan.owner({ args })).toMatchObject({ state: 'delivered' })
  },
)

test(
  'a parent pause during provider handoff keeps the owner message retryable',
  async () => {
    const titan = await othrys.titan()
    const { worker } = await titan.startTask({ key: 'handoff-paused' })
    await until({
      what: 'the original worker to finish',
      check: () => worker.answered === 1,
    })
    const task = await titan.task({ key: 'handoff-paused' })
    const start = othrys.codex.holdStart({ task: task.id })
    onTestFinished(() => start.release())
    const sent = await titan.owner({
      args: [
        'task',
        'send',
        task.id,
        '--harness',
        'codex',
        '--text',
        'Keep this queued instruction',
        '--event-id',
        'paused-handoff-input',
      ],
    })
    await until({
      what: 'the fake provider opening to block',
      check: start.entered,
    })
    await titan.owner({ args: ['pause'] })
    start.release()
    await until({
      what: 'the rejected opening to settle',
      check: async () => {
        const shown = await titan.owner({
          args: [
            'task',
            'show',
            task.id,
            '--full',
          ],
        })
        const reply = shown.task.replies?.find((reply: { id: string }) => reply.id === sent.reply)

        return reply?.state === 'failed' || reply?.detail !== undefined
      },
    })
    const shown = await titan.owner({
      args: [
        'task',
        'show',
        task.id,
        '--full',
      ],
    })
    expect(shown.task.replies.find((reply: { id: string }) => reply.id === sent.reply).state).toBe('queued')
    expect(othrys.codex.sessions.flatMap(session => session.received).filter(text => text.includes('Keep this queued instruction'))).toHaveLength(0)
    await titan.owner({ args: ['resume'] })
    await until({
      what: 'the retained owner instruction to reach Codex once',
      check: () => othrys.codex.sessions.flatMap(session => session.received).filter(text => text.includes('Keep this queued instruction')).length === 1,
    })
  },
)

test(
  'a message sent while the card\'s worker starts is queued for that worker and starts no second one',
  async () => {
    const titan = await othrys.titan()
    const folder = titan.folder({ name: 'early-message' })
    await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--key',
        'early',
        '--title',
        'Update the readme',
        '--folder',
        folder,
      ],
    })
    const task = await titan.task({ key: 'early' })
    const start = othrys.codex.holdStart({ task: task.id })
    onTestFinished(() => start.release())
    await titan.owner({
      args: [
        'task',
        'send',
        'early',
        '--text',
        'Update the main readme',
        '--harness',
        'codex',
      ],
    })
    await until({
      what: 'the worker to start opening',
      check: start.entered,
    })
    const early = await titan.owner({
      args: [
        'task',
        'send',
        'early',
        '--text',
        'Go ahead with the readme',
        '--harness',
        'codex',
        '--event-id',
        'early-go',
      ],
    })
    expect(early).toMatchObject({ state: 'queued' })
    start.release()
    await until({
      what: 'the early message to reach the starting worker',
      check: () => othrys.codex.sessions.some(session =>
        session.cwd === folder && session.received.some(text => text.includes('Go ahead with the readme'))),
    })
    const shown = await titan.owner({
      args: [
        'task',
        'show',
        'early',
        '--full',
      ],
    })
    expect(shown.task.replies.find((reply: { id: string }) => reply.id === 'early-go').state).not.toBe('failed')
    expect(othrys.codex.sessions.filter(session => session.cwd === folder)).toHaveLength(1)
    expect(othrys.claude.sessions.filter(session => session.cwd === folder)).toHaveLength(0)
  },
)

test(
  'a started card gives its worker the description once, then the prompt',
  async () => {
    const titan = await othrys.titan()
    const folder = titan.folder({ name: 'prompted-start' })
    await titan.owner({
      args: [
        'task',
        'create',
        '--key',
        'prompted',
        '--title',
        'Add a reading list',
        '--brief',
        'Let readers save books and mark them as finished.',
        '--folder',
        folder,
        '--start',
        '--harness',
        'claude',
        '--prompt',
        'Start with a minimal list.',
      ],
    })
    const worker = await titan.agent({ cwd: folder })
    await until({
      what: 'the prompted start to reach the worker',
      check: () => worker.answered === 1,
    })
    const [opening = ''] = worker.received
    const task = await titan.task({ key: 'prompted' })
    const records = taskFolder({ task: task.id })
    const brief = join(
      records,
      'brief.md',
    )
    const state = join(
      records,
      'state.md',
    )
    expect(opening).toContain(`A task's current state is in ${JSON.stringify(state)}; read it first. Then read ${JSON.stringify(brief)} for your assignment; state.md is the progress summary.`)
    expect(readFileSync(
      brief,
      'utf8',
    )).toBe('Let readers save books and mark them as finished.')
    expect(opening.split('Let readers save books and mark them as finished.')).toHaveLength(2)
    expect(opening.indexOf('Let readers save books')).toBeLessThan(opening.indexOf('Start with a minimal list.'))
    const plainFolder = titan.folder({ name: 'plain-start' })
    await titan.owner({
      args: [
        'task',
        'create',
        '--title',
        'Add a shelf',
        '--brief',
        'Group saved books by shelf.',
        '--folder',
        plainFolder,
        '--start',
        '--harness',
        'claude',
      ],
    })
    const plain = await titan.agent({ cwd: plainFolder })
    await until({
      what: 'the plain start to reach the worker',
      check: () => plain.answered === 1,
    })
    expect((plain.received[0] ?? '').split('Group saved books by shelf.')).toHaveLength(2)
  },
)

test.each([
  {
    working: true,
    harness: 'codex',
  },
  {
    working: false,
    harness: 'claude',
  },
] as const)(
  'the installed send moves a worker to another account (working: $working)',
  async ({
    working,
    harness,
  }) => {
    const titan = await othrys.titan()
    const key = working ? 'move-working' : 'move-idle'
    const account = `${harness}:${key}`
    const login = titan.folder({ name: `${key}-login` })
    const {
      folder,
      worker,
    } = await titan.startTask({ key })
    await until({
      what: 'the original launch to finish',
      check: () => worker.answered >= 1,
    })
    const task = await titan.task({ key })
    const card = () => othrys.home().scopes[titan.id]!.state.cards[task.id]!
    expect(card().agent?.account).not.toBe(account)
    await titan.owner({
      args: [
        'account',
        'set',
        account,
        '--provider',
        harness,
        '--folder',
        login,
      ],
    })
    const report = prepareWorkerLogFile({ taskId: task.id })
    const held = othrys.claude.plan({
      titan: titan.id,
      match: ({ text }) => text.includes('Keep the old account busy'),
      hold: true,
    })
    onTestFinished(held.release)
    const run = ({ args }: { args: string[] }) => installedCli({
      args: [
        ...args,
        '--titan',
        titan.id,
        '--json',
      ],
      env: { ...process.env },
    })

    const agentQueue = await installedCli({
      args: [
        'send',
        '--task',
        task.id,
        '--queue',
        '--text',
        'Do not queue this as a worker',
        '--titan',
        titan.id,
        '--json',
      ],
      env: worker.env,
    })
    expect(agentQueue.status).not.toBe(0)
    expect(JSON.parse(agentQueue.stderr).code).toBe('VALIDATION_ERROR')
    expect(worker.received.some(text => text.includes('Do not queue this as a worker'))).toBe(false)

    if (working) {
      expect((await run({
        args: [
          'send',
          '--task',
          task.id,
          '--text',
          'Keep the old account busy',
        ],
      })).status).toBe(0)
      await until({
        what: 'the old account to be working',
        check: async () => worker.received.some(text => text.includes('Keep the old account busy'))
          && (await titan.task({ key })).status === 'running',
      })
      expect((await run({
        args: [
          'send',
          '--task',
          task.id,
          '--queue',
          '--text',
          'Take this waiting message',
        ],
      })).status).toBe(0)
    }

    for (const flags of [
      [
        '--account',
        'claude:missing-move',
      ],
      [
        '--account',
        account,
        '--harness',
        harness === 'claude' ? 'codex' : 'claude',
      ],
    ]) {
      const refused = await run({
        args: [
          'send',
          '--task',
          task.id,
          ...flags,
          '--text',
          'Refuse this switch',
        ],
      })
      expect(refused.status).not.toBe(0)
      expect(JSON.parse(refused.stderr).code).toBe('NO_ACCOUNTS')
      expect(worker.closed).toBe(false)
    }

    const badEffort = await run({
      args: [
        'send',
        '--task',
        task.id,
        '--account',
        account,
        '--effort',
        'banana',
        '--text',
        'Refuse this effort',
      ],
    })
    expect(badEffort.status).not.toBe(0)
    expect(JSON.parse(badEffort.stderr).code).toBe('VALIDATION_ERROR')
    expect(worker.closed).toBe(false)

    othrys[harness].plan({
      titan: titan.id,
      match: ({ text }) => text.includes('Continue on the chosen account'),
      beforeStop: () => appendFileSync(
        report,
        'waiting: Waiting for the next instruction\n',
      ),
    })
    const args = [
      'send',
      '--task',
      task.id,
      '--account',
      account,
      '--text',
      'Continue on the chosen account',
      '--idempotency-key',
      `${key}-send`,
      ...working ? [] : [
        '--harness',
        'claude',
        '--model',
        'sonnet',
        '--effort',
        'high',
      ],
    ]
    const sent = await run({ args })
    expect(
      sent.status,
      sent.stderr,
    ).toBe(0)
    const receipt = parsed(sent)
    const next = await until({
      what: 'one new session on the chosen account to take the message',
      check: () => othrys[harness].sessions.find(session => session.cwd === folder
        && session.id !== worker.id
        && session.received.some(text => text.includes('Continue on the chosen account'))
        && card().agent?.account === account),
    })
    expect(worker.closed).toBe(true)
    const loginVariable = harness === 'claude' ? 'CLAUDE_CONFIG_DIR' : 'CODEX_HOME'
    expect(next.env[loginVariable]).toBe(login)

    if (!working) {
      expect(next.model).toBe('sonnet')
      expect(card().settings?.effort).toBe('high')
    }

    expect(card().agent?.account).toBe(account)
    expect((await run({ args })).status).toBe(0)
    expect(parsed(await run({ args })).reply.reply).toBe(receipt.reply.reply)
    expect(next.received.filter(text => text.includes('Continue on the chosen account'))).toHaveLength(1)
    expect(othrys[harness].sessions.filter(session => session.cwd === folder
      && session.id !== worker.id)).toHaveLength(1)

    if (working) {
      await until({
        what: 'the waiting message to follow the account move once',
        check: () => next.received.some(text => text.includes('Take this waiting message')),
      })
      expect(next.received.filter(text => text.includes('Take this waiting message'))).toHaveLength(1)
      expect(worker.received.some(text => text.includes('Take this waiting message'))).toBe(false)
    }
  },
)

test.each([
  {
    command: 'task send',
    harness: 'claude',
    kept: false,
    failStart: false,
  },
  {
    command: 'send',
    harness: 'claude',
    kept: true,
    failStart: false,
  },
  {
    command: 'task send',
    harness: 'codex',
    kept: false,
    failStart: true,
  },
])(
  '$command to a done card starts fresh on its old branch ($harness, retained: $kept, failed start: $failStart)',
  async ({
    command,
    harness,
    kept,
    failStart,
  }) => {
    const titan = await othrys.titan()
    const name = `follow-up-${harness}-${command.replaceAll(
      ' ',
      '-',
    )}`
    await createProject({
      titan,
      landing: 'branch',
      name,
    })
    await titan.owner({
      args: [
        'task',
        'create',
        '--key',
        'finished',
        '--title',
        'Finished work',
        '--project',
        name,
        '--harness',
        harness,
      ],
    })
    const card = await titan.task({ key: 'finished' })
    const original = await titan.agent({
      cwd: loadTitan({ titanId: titan.id }).state.cards[card.id]!.folder!,
    })
    await until({
      what: 'the original turn finishes',
      check: () => original.answered === 1,
    })
    const branch = git({
      cwd: original.cwd,
      args: [
        'branch',
        '--show-current',
      ],
    })
    await titan.owner({
      args: [
        'outcome',
        'finished',
        'done',
        '--actor',
        'titan',
      ],
    })
    await until({
      what: 'the done card releases its copy',
      check: () => loadTitan({ titanId: titan.id }).state.cards[card.id]?.copy?.state === 'removed',
    })
    const retainedFile = join(
      original.cwd,
      'unfinished.txt',
    )

    if (kept) {
      writeFileSync(
        retainedFile,
        'Keep this work',
      )
    }

    const held = failStart ? othrys.codex.holdStart({ task: card.id }) : undefined
    onTestFinished(() => held?.release())
    const args = command === 'task send'
      ? [
        'task',
        'send',
        'finished',
        '--harness',
        harness,
        '--text',
        'Check the export again',
      ]
      : [
        'send',
        '--task',
        'finished',
        '--actor',
        'titan',
        '--text',
        'Check the export again',
        '--about',
        'update',
      ]
    await titan.owner({ args })

    if (held) {
      await until({
        what: 'the fresh provider to start opening',
        check: held.entered,
      })
      await held.die()
      held.release()
      await until({
        what: 'the failed start to leave a retryable receipt',
        check: () => loadTitan({ titanId: titan.id }).state.cards[card.id]?.replies?.some(reply => reply.text === 'Check the export again' && reply.state === 'failed'),
      })
      await othrys.restart({ restored: titan })
      await titan.owner({ args })
    }

    const provider = harness === 'claude' ? othrys.claude : othrys.codex
    const fresh = await until({
      what: 'the follow-up reaches a fresh worker',
      check: () => {
        const failed = loadTitan({ titanId: titan.id }).state.cards[card.id]?.replies?.filter(reply => reply.text === 'Check the export again').at(-1)

        if (failed?.state === 'failed') {
          throw new Error(`Follow-up failed: ${failed.detail}`)
        }

        return provider.sessions.find(session => session.env.OTHRYS_ACTOR === `worker:${card.id}` && session.id !== original.id && session.received.some(text => text.includes('Check the export again')))
      },
    })
    expect(fresh.resumed).toBe(false)

    if (kept) {
      expect(readFileSync(
        retainedFile,
        'utf8',
      )).toBe('Keep this work')
    }

    expect(git({
      cwd: fresh.cwd,
      args: [
        'branch',
        '--show-current',
      ],
    })).toBe(branch)
    expect(fresh.received[0]).toContain('Read the card record first')
    expect(fresh.received[0]).toContain('bs=8192 count=1 skip=0')
    expect(fresh.received[0]).toContain('--before')
    expect(fresh.received[0]).toContain('never read the whole conversation')
    const named = [...fresh.received[0]!.matchAll(/`othrys (task (?:activity|history) [^`]+)`/g)]
      .map(match => match[1]!.split(' '))
    expect(named.map(([
      , action,
    ]) => action)).toEqual([
      'activity',
      'history',
    ])

    for (const args of named) {
      const answer = await installedCli({
        args,
        env: fresh.env,
      })
      expect(
        answer.status,
        answer.stderr,
      ).toBe(0)
    }

    await until({
      what: 'the follow-up receipt is delivered',
      check: () => loadTitan({ titanId: titan.id }).state.cards[card.id]?.replies?.some(reply => reply.text === 'Check the export again' && reply.state === 'delivered'),
    })
  },
)
