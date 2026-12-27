// Runs for: apps/server/agents, apps/server/workers/hosting
import { spawn } from 'node:child_process'
import { EventEmitter, once } from 'node:events'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, onTestFinished, test } from 'vitest'
import { trackChildren } from '#agents/children.ts'
import { treeAlive } from '#agents/stop-child.ts'
import { othrysHome } from '#store/paths.ts'
import { removeScratch } from '../setup/scratch.ts'

async function processWithHeldExit() {
  const child = spawn(
    process.execPath,
    [
      '-e',
      'setInterval(() => {}, 1000)',
    ],
    {
      detached: true,
      stdio: 'ignore',
    },
  )
  const ended = once(
    child,
    'exit',
  )
  onTestFinished(async () => {
    child.kill('SIGKILL')
    await ended
  })
  await once(
    child,
    'spawn',
  )
  const reported = Object.assign(
    new EventEmitter(),
    {
      pid: child.pid,
      exitCode: null as number | null,
      signalCode: null as NodeJS.Signals | null,
    },
  )

  return {
    reported,
    end: async () => {
      child.kill('SIGTERM')
      await ended
      reported.exitCode = child.exitCode
      reported.signalCode = child.signalCode
    },
    deliverExit: () => reported.emit('exit'),
    running: () => treeAlive({ pid: child.pid! }),
  }
}

function titanFolder({ titanId }: { titanId: string }) {
  const folder = join(
    othrysHome(),
    'titans',
    titanId,
  )
  mkdirSync(
    folder,
    { recursive: true },
  )

  return {
    folder,
    path: join(
      folder,
      'children.json',
    ),
  }
}

test.each([
  { closed: false },
  { closed: true },
])(
  'an exit after tracker close=$closed keeps the correct process record',
  async ({ closed }) => {
    const titanId = closed ? 'closed-tracker' : 'open-tracker'
    const {
      folder,
      path,
    } = titanFolder({ titanId })
    const tracker = trackChildren({ titanId })
    const agent = await processWithHeldExit()
    await tracker.spawned({ child: agent.reported })
    expect(JSON.parse(readFileSync(
      path,
      'utf8',
    ))).toMatchObject([{ pid: agent.reported.pid }])

    if (closed) {
      await tracker.close()
      removeScratch({ path: folder })
    }

    await agent.end()
    expect(() => agent.deliverExit()).not.toThrow()

    if (closed) {
      expect(() => tracker.associate({
        pid: agent.reported.pid!,
        task: 'late-association',
      })).not.toThrow()
      expect(existsSync(folder)).toBe(false)
    } else {
      expect(JSON.parse(readFileSync(
        path,
        'utf8',
      ))).toEqual([])
      await tracker.close()
    }
  },
)

test(
  'an explicit stop still forgets the process after the tracker closes while its home remains open',
  async () => {
    const titanId = 'closed-stop'
    const { path } = titanFolder({ titanId })
    const tracker = trackChildren({ titanId })
    const agent = await processWithHeldExit()
    await tracker.spawned({ child: agent.reported })
    await tracker.close()
    await tracker.stopAll()
    expect(agent.running()).toBe(false)
    expect(JSON.parse(readFileSync(
      path,
      'utf8',
    ))).toEqual([])
    expect(() => agent.deliverExit()).not.toThrow()
  },
)

test(
  'a process registration pending at close cannot write after the home is removed',
  async () => {
    const titanId = 'pending-registration'
    const { folder } = titanFolder({ titanId })
    const tracker = trackChildren({ titanId })
    const agent = await processWithHeldExit()
    const registration = tracker.spawned({ child: agent.reported })
    await tracker.close()
    removeScratch({ path: folder })
    await expect(registration).resolves.toBeUndefined()
    expect(existsSync(folder)).toBe(false)
  },
)

test(
  'an explicit stop owns a registration that was still pending when the tracker closed',
  async () => {
    const titanId = 'pending-stop'
    const { path } = titanFolder({ titanId })
    const tracker = trackChildren({ titanId })
    const agent = await processWithHeldExit()
    const registration = tracker.spawned({ child: agent.reported })
    await tracker.close()
    await tracker.stopAll()
    await registration
    expect(agent.running()).toBe(false)
    expect(JSON.parse(readFileSync(
      path,
      'utf8',
    ))).toEqual([])
  },
)

test(
  'closing drains pending registrations so a replacement tracker can recover their process',
  async () => {
    const titanId = 'pending-recovery'
    const { path } = titanFolder({ titanId })
    const tracker = trackChildren({ titanId })
    const agent = await processWithHeldExit()
    const registration = tracker.spawned({ child: agent.reported })
    onTestFinished(() => registration)
    await tracker.close()
    expect(JSON.parse(readFileSync(
      path,
      'utf8',
    ))).toMatchObject([{ pid: agent.reported.pid }])
    const replacement = trackChildren({ titanId })
    expect(await replacement.sweep()).toBe(true)
    expect(agent.running()).toBe(false)
    expect(JSON.parse(readFileSync(
      path,
      'utf8',
    ))).toEqual([])
    await replacement.close()
  },
)

test(
  'closing reports every failed registration after all have settled',
  async () => {
    const titanId = 'failed-registrations'
    const { folder } = titanFolder({ titanId })
    removeScratch({ path: folder })
    writeFileSync(
      folder,
      'not a directory',
    )
    const tracker = trackChildren({ titanId })
    const agents = await Promise.all([
      processWithHeldExit(),
      processWithHeldExit(),
    ])
    const registrations = agents.map(agent => tracker.spawned({
      child: agent.reported,
    }))
    const settled = await Promise.allSettled([
      tracker.close(),
      ...registrations,
    ])
    expect(settled[0]).toMatchObject({
      status: 'rejected',
      reason: {
        errors: [
          { code: 'ENOTDIR' },
          { code: 'ENOTDIR' },
        ],
      },
    })
    expect(settled.slice(1)).toMatchObject([
      {
        status: 'rejected',
        reason: { code: 'ENOTDIR' },
      },
      {
        status: 'rejected',
        reason: { code: 'ENOTDIR' },
      },
    ])
  },
)
