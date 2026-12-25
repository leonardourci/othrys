// Runs for: apps/desktop, apps/mobile, apps/server/cli/version.ts, apps/server/setup, apps/server/upgrade, scripts/desktop
import { expect, onTestFinished, test } from 'vitest'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { installedVersion } from '#cli/version.ts'
import { localToken } from '#app/server-state.ts'
import { updateDesktopService } from '#setup/desktop.ts'
import { serviceFile } from '#setup/service.ts'
import { startOthrys, until } from '../setup/othrys.ts'
import { editSettings } from '../setup/settings-file.ts'

test(
  'app updates authenticate, verify the running service, reserve an idle restart before admitting more turns, and deliver what was sent meanwhile when the restart did not happen',
  async () => {
    let releaseRestart = () => {}
    let restarts = 0
    const app = await startOthrys({
      restart: () => {
        restarts++

        return new Promise<void>(resolve => {
          releaseRestart = resolve
        })
      },
    })
    const titan = await app.titan()
    const endpoint = `http://127.0.0.1:${app.port()}/api/desktop-update`
    const request = ({ version = 'v99.0.0' } = {}) => fetch(
      endpoint,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${localToken()}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ version }),
      },
    )
    expect((await fetch(
      endpoint,
      { method: 'POST' },
    )).status).toBe(401)
    const runtime = {
      node: process.execPath,
      cli: process.argv[1],
    }
    expect(await updateDesktopService(runtime)).toBe('unchanged')
    editSettings({
      change: ({ document }) => {
        document.global.desktopUpdates = true
      },
    })
    const service = serviceFile()
    mkdirSync(
      dirname(service.path),
      { recursive: true },
    )
    const serviceDefinition = 'a service owned by the app'
    writeFileSync(
      service.path,
      serviceDefinition,
    )
    const marker = join(
      process.env.OTHRYS_HOME!,
      'desktop-service.json',
    )
    const ownership = {
      [process.platform === 'linux' ? 'unit' : 'plist']: serviceDefinition,
      ...runtime,
    }
    writeFileSync(
      marker,
      JSON.stringify(ownership),
    )
    expect(await updateDesktopService({
      ...runtime,
      cli: service.path,
    })).toBe('unchanged')
    expect(await (await request()).json()).toEqual({ update: 'unchanged' })
    process.env.OTHRYS_SERVICE_ROLE = 'application'
    writeFileSync(
      marker,
      JSON.stringify({
        ...ownership,
        cli: '/not/the/running/service',
      }),
    )
    expect(await (await request()).json()).toEqual({ update: 'unchanged' })
    writeFileSync(
      marker,
      JSON.stringify(ownership),
    )
    const created = await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--title',
        'Preparing worker',
        '--folder',
        titan.folder({ name: 'preparing-update-worker' }),
      ],
    })
    const task = created.card.id as string
    const held = app.codex.holdStart({ task })
    const pending = titan.owner({
      args: [
        'task',
        'start',
        task,
        '--harness',
        'codex',
      ],
    })
    onTestFinished(async () => {
      held.release()
      releaseRestart()
      await Promise.allSettled([pending])
    })
    await until({
      what: 'provider startup to pause',
      check: held.entered,
    })
    const idle = async () => (await (await fetch(`http://127.0.0.1:${app.port()}/health`)).json()).midTurn === false
    await until({
      what: 'idle while provider startup is pending',
      check: idle,
    })
    expect(await (await request()).json()).toEqual({ update: 'waiting' })
    expect(restarts).toBe(0)
    held.release()
    await pending
    await until({
      what: 'worker startup to finish its turn',
      check: idle,
    })

    const turn = app.claude.plan({
      titan: titan.id,
      text: 'hold update',
      reply: 'Done',
      partial: 'Busy',
      hold: true,
    })
    await titan.chat({ text: 'hold update' })
    const working = async () => (await (await fetch(`http://127.0.0.1:${app.port()}/health`)).json()).midTurn
    await until({
      what: 'agent mid-turn',
      check: working,
    })
    expect(await (await request()).json()).toEqual({ update: 'waiting' })
    expect(restarts).toBe(0)
    turn.release()
    await until({
      what: 'agent between turns',
      check: async () => await working() === false,
    })
    expect(await (await request({ version: installedVersion() })).json()).toEqual({ update: 'current' })
    expect(restarts).toBe(0)
    expect(await (await request()).json()).toEqual({ update: 'restarting' })
    expect(restarts).toBe(1)
    expect(await (await request()).json()).toEqual({ update: 'waiting' })

    try {
      await titan.owner({
        args: [
          'titan',
          'send',
          '--text',
          'queued during restart',
        ],
      })
      expect(await working()).toBe(false)
    } finally {
      releaseRestart()
    }

    await until({
      what: 'the message sent during the reserved restart to reach Titan',
      check: () => app.claude.sessions.some(session => session.env.OTHRYS_TITAN === titan.id
        && session.received.some(text => text.includes('queued during restart'))),
    })
  },
)
