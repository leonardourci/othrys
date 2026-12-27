// Runs for: apps/server/agents, apps/server/workers/hosting
import { spawn } from 'node:child_process'
import { EventEmitter, once } from 'node:events'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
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

test.each([
  { closed: false },
  { closed: true },
])(
  'an exit after tracker close=$closed keeps the correct process record',
  async ({ closed }) => {
    const titanId = closed ? 'closed-tracker' : 'open-tracker'
    const folder = join(
      othrysHome(),
      'titans',
      titanId,
    )
    mkdirSync(
      folder,
      { recursive: true },
    )
    const path = join(
      folder,
      'children.json',
    )
    const tracker = trackChildren({ titanId })
    const agent = await processWithHeldExit()
    await tracker.spawned({ child: agent.reported })
    expect(JSON.parse(readFileSync(
      path,
      'utf8',
    ))).toMatchObject([{ pid: agent.reported.pid }])

    if (closed) {
      tracker.close()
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
      tracker.close()
    }
  },
)

test(
  'an explicit stop still forgets the process after the tracker closes while its home remains open',
  async () => {
    const titanId = 'closed-stop'
    const folder = join(
      othrysHome(),
      'titans',
      titanId,
    )
    mkdirSync(
      folder,
      { recursive: true },
    )
    const path = join(
      folder,
      'children.json',
    )
    const tracker = trackChildren({ titanId })
    const agent = await processWithHeldExit()
    await tracker.spawned({ child: agent.reported })
    tracker.close()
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
    const folder = join(
      othrysHome(),
      'titans',
      titanId,
    )
    mkdirSync(
      folder,
      { recursive: true },
    )
    const tracker = trackChildren({ titanId })
    const agent = await processWithHeldExit()
    const registration = tracker.spawned({ child: agent.reported })
    tracker.close()
    removeScratch({ path: folder })
    await expect(registration).resolves.toBeUndefined()
    expect(existsSync(folder)).toBe(false)
  },
)

test(
  'an explicit stop owns a registration that was still pending when the tracker closed',
  async () => {
    const titanId = 'pending-stop'
    const folder = join(
      othrysHome(),
      'titans',
      titanId,
    )
    mkdirSync(
      folder,
      { recursive: true },
    )
    const path = join(
      folder,
      'children.json',
    )
    const tracker = trackChildren({ titanId })
    const agent = await processWithHeldExit()
    const registration = tracker.spawned({ child: agent.reported })
    tracker.close()
    await tracker.stopAll()
    await registration
    expect(agent.running()).toBe(false)
    expect(JSON.parse(readFileSync(
      path,
      'utf8',
    ))).toEqual([])
  },
)
