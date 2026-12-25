// Runs for: apps/desktop, apps/mobile, apps/server/setup, scripts/desktop
import { taskFolder } from '../setup/task-folder.ts'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { afterAll, expect, test } from 'vitest'
import { startDesktop, stopDesktop } from '#setup/desktop.ts'
import { desktopServiceMarker, interactiveServiceFile, serviceFile, setupService } from '#setup/service.ts'
import { readSettingsFile } from '#settings/file.ts'
import { editSettings } from '../setup/settings-file.ts'
import { installDesktopApp } from '../../apps/desktop/install.ts'
import { mkdtemp, readlink, readdir, symlink, mkdir, writeFile } from 'node:fs/promises'
import { CLI, othrys, parsed, until } from '../setup/othrys.ts'

let serverPid: number | undefined

afterAll(async () => {
  if (serverPid) {
    process.kill(
      serverPid,
      'SIGTERM',
    )
    await until({
      what: 'the trial server to exit',
      check: () => {
        try {
          process.kill(
            serverPid!,
            0,
          )

          return false
        } catch {
          return true
        }
      },
    })
  }
})

test(
  'the Mac app installs a working service and CLI, attaches without changing them, and stops owning a replaced service',
  async () => {
    const reservation = createServer()
    await new Promise<void>(resolve => reservation.listen(
      0,
      '127.0.0.1',
      resolve,
    ))
    const port = (reservation.address() as { port: number }).port
    await new Promise<void>(resolve => reservation.close(() => resolve()))
    const bin = join(
      homedir(),
      'fake-launchd',
    )
    mkdirSync(
      bin,
      { recursive: true },
    )
    const fixture = join(
      import.meta.dirname,
      '../setup/fixtures/desktop-launchctl.mjs',
    )
    writeFileSync(
      join(
        bin,
        'launchctl',
      ),
      `#!/bin/sh\nexec "${process.execPath}" "${fixture}" "$@"\n`,
      { mode: 0o755 },
    )
    writeFileSync(
      join(
        bin,
        'gh',
      ),
      '#!/bin/sh\nexit 1\n',
      { mode: 0o755 },
    )
    process.env.PATH = `${bin}:${process.env.PATH}`
    process.env.ELECTRON_RUN_AS_NODE = '1'
    writeFileSync(
      join(
        homedir(),
        '.local',
      ),
      'blocked parent',
    )
    await expect(startDesktop({
      platform: 'darwin',
      node: process.execPath,
      cli: CLI,
      port,
    })).rejects.toThrow()
    expect(existsSync(serviceFile({ platform: 'darwin' }).path)).toBe(false)
    rmSync(join(
      homedir(),
      '.local',
    ))
    expect(() => setupService({
      platform: 'darwin',
      port,
      onCreated: () => {
        throw new Error('Cannot record service ownership')
      },
    })).toThrow('Cannot record service ownership')
    expect(existsSync(serviceFile({ platform: 'darwin' }).path)).toBe(false)
    const installed = await startDesktop({
      platform: 'darwin',
      node: process.execPath,
      cli: CLI,
      port,
    })
    serverPid = installed.pid
    expect(installed.installed).toBe(true)
    expect(installed.owned).toBe(true)
    const shim = join(
      homedir(),
      '.local/bin/othrys',
    )
    const created = JSON.parse(execFileSync(
      shim,
      [
        'task',
        'create',
        '--title',
        'Mac trial',
        '--brief',
        'A scratch task',
        '--json',
      ],
      { encoding: 'utf8' },
    ))
    expect(created.task).toMatch(/^task-/)
    expect(readFileSync(
      join(
        taskFolder({ task: created.task }),
        'task.log',
      ),
      'utf8',
    )).toContain('Mac trial')
    const plist = serviceFile({ platform: 'darwin' }).path
    const before = readFileSync(
      plist,
      'utf8',
    )
    expect(before).toContain('<key>ELECTRON_RUN_AS_NODE</key><string>1</string>')
    expect(before).toContain(`<key>HOME</key><string>${homedir()}</string>`)
    const key = '<key>ProcessType</key><string>Interactive</string>'
    expect(before).toContain(key)
    const legacy = before.replace(
      `${key}\n`,
      '',
    )
    const marker = desktopServiceMarker()
    const ownership = JSON.parse(readFileSync(
      marker,
      'utf8',
    ))
    writeFileSync(
      plist,
      legacy,
    )
    writeFileSync(
      marker,
      JSON.stringify({
        ...ownership,
        plist: legacy,
      }),
    )
    expect(interactiveServiceFile({ platform: 'darwin' })).toBe(true)
    const migrated = readFileSync(
      plist,
      'utf8',
    )
    expect(migrated).toContain(key)
    const migratedOwnership = {
      ...ownership,
      plist: migrated,
    }
    expect(JSON.parse(readFileSync(
      marker,
      'utf8',
    ))).toEqual(migratedOwnership)
    expect(interactiveServiceFile({ platform: 'darwin' })).toBe(false)
    const background = migrated.replace(
      key,
      '<key>ProcessType</key><string>Background</string>',
    )
    writeFileSync(
      plist,
      background,
    )
    writeFileSync(
      marker,
      JSON.stringify({
        ...ownership,
        plist: background,
      }),
    )
    expect(interactiveServiceFile({ platform: 'darwin' })).toBe(true)
    expect(readFileSync(
      plist,
      'utf8',
    )).toBe(migrated)
    expect(JSON.parse(readFileSync(
      marker,
      'utf8',
    ))).toEqual(migratedOwnership)
    rmSync(shim)
    const attached = await startDesktop({
      platform: 'darwin',
      node: '/not-used',
      cli: '/not-used',
    })
    expect(attached.pid).toBe(installed.pid)
    expect(attached.installed).toBe(false)
    expect(attached.owned).toBe(true)
    expect(existsSync(shim)).toBe(true)
    expect(readFileSync(
      plist,
      'utf8',
    )).toBe(migrated)
    const checked = parsed(await othrys({
      args: [
        'setup',
        'check',
        '--json',
      ],
      env: process.env,
    }))
    expect(checked.missing).toEqual(expect.arrayContaining([expect.objectContaining({ name: 'gh' })]))
    const login = join(
      homedir(),
      'custom-codex',
    )
    mkdirSync(login)
    writeFileSync(
      join(
        bin,
        'codex',
      ),
      `#!/bin/sh\n[ "$1" = login ] && [ "$2" = status ] && [ "$CODEX_HOME" = "${login}" ]\n`,
      { mode: 0o755 },
    )
    writeFileSync(
      join(
        bin,
        'claude',
      ),
      '#!/bin/sh\nexit 1\n',
      { mode: 0o755 },
    )
    editSettings({
      change: ({ document }) => {
        document.accounts = {
          'codex:custom': {
            provider: 'codex',
            folder: login,
          },
        }
        document.dispatch = {
          main: 'codex:custom',
          rules: {},
          default: [
            {
              harness: 'codex',
              model: 'gpt-6.1-sol',
            },
          ],
        }
      },
    })
    expect(readSettingsFile().issue).toBeUndefined()
    const accountCheck = parsed(await othrys({
      args: [
        'setup',
        'check',
        '--json',
      ],
      env: process.env,
    }))
    expect((accountCheck.missing as { name: string }[]).filter(item => item.name.startsWith('auth:'))).toEqual([])
    editSettings({
      change: ({ document }) => {
        document.accounts = {
          'codex:custom': {
            provider: 'codex',
            folder: homedir(),
          },
        }
      },
    })
    const unauthenticated = parsed(await othrys({
      args: [
        'setup',
        'check',
        '--json',
      ],
      env: process.env,
    }))
    expect(unauthenticated.missing).toEqual(expect.arrayContaining([expect.objectContaining({ name: 'auth:codex:custom' })]))
    expect(stopDesktop({ platform: 'darwin' })).toBe(false)
    expect(existsSync(join(
      process.env.OTHRYS_HOME!,
      'desktop-stopped',
    ))).toBe(false)
    editSettings({
      change: ({ document }) => {
        document.global.desktopStopOnQuit = true
      },
    })
    const loadedJob = join(
      process.env.OTHRYS_HOME!,
      'desktop-loaded-job',
    )
    const installedJob = readFileSync(
      loadedJob,
      'utf8',
    )
    writeFileSync(
      loadedJob,
      installedJob.replace(
        'arguments = {',
        'arguments = {\n\t\t/another/runtime',
      ),
    )
    expect(stopDesktop({ platform: 'darwin' })).toBe(false)
    writeFileSync(
      loadedJob,
      installedJob,
    )
    const originalHome = process.env.HOME!
    const linkedHome = join(
      process.env.TMPDIR!,
      'linked-home',
    )
    symlinkSync(
      originalHome,
      linkedHome,
    )
    process.env.HOME = linkedHome

    try {
      expect(stopDesktop({ platform: 'darwin' })).toBe(true)
    } finally {
      process.env.HOME = originalHome
    }

    await until({
      what: 'the service to stop on quit',
      check: () => {
        try {
          process.kill(
            serverPid!,
            0,
          )

          return false
        } catch {
          return true
        }
      },
    })
    serverPid = undefined
    rmSync(shim)
    const restarted = await startDesktop({
      platform: 'darwin',
      node: process.execPath,
      cli: CLI,
      port,
    })
    serverPid = restarted.pid
    expect(restarted.owned).toBe(true)
    expect(restarted.installed).toBe(false)
    expect(execFileSync(
      shim,
      ['--help'],
      { encoding: 'utf8' },
    )).toContain('othrys')
    writeFileSync(
      plist,
      `${legacy}\n`,
    )
    expect(interactiveServiceFile({ platform: 'darwin' })).toBe(true)
    expect(JSON.parse(readFileSync(
      marker,
      'utf8',
    ))).toEqual(migratedOwnership)
    const external = await startDesktop({
      platform: 'darwin',
      node: '/not-used',
      cli: '/not-used',
    })
    expect(external.owned).toBe(false)
    expect(stopDesktop({ platform: 'darwin' })).toBe(false)
    expect(existsSync(shim)).toBe(true)
    const preview = setupService({
      platform: 'darwin',
      preview: true,
    })
    expect(preview.path).toBe(plist)
  },
)

test(
  'installing the Mac app keeps relative framework links and refuses to overwrite an existing app',
  async () => {
    const root = await mkdtemp(join(
      process.env.TMPDIR!,
      'install-',
    ))
    const bundle = join(
      root,
      'Downloads/Contents/Othrys.app',
    )
    const frameworks = join(
      bundle,
      'Contents/Frameworks',
    )
    await mkdir(
      frameworks,
      { recursive: true },
    )
    await writeFile(
      join(
        frameworks,
        'Runtime',
      ),
      'runtime',
    )
    await symlink(
      'Runtime',
      join(
        frameworks,
        'Current',
      ),
    )
    const socket = createServer()
    await new Promise<void>(resolve => socket.listen(
      join(
        bundle,
        'socket',
      ),
      resolve,
    ))

    try {
      await expect(installDesktopApp({
        bundle,
        userHome: root,
      })).rejects.toThrow()
      expect(existsSync(join(
        root,
        'Applications/Othrys.app',
      ))).toBe(false)
      expect(await readdir(join(
        root,
        'Applications',
      ))).toEqual([])
    } finally {
      await new Promise<void>(resolve => socket.close(() => resolve()))
    }

    const installed = await installDesktopApp({
      bundle,
      userHome: root,
    })
    expect(await readlink(join(
      installed,
      'Contents/Frameworks/Current',
    ))).toBe('Runtime')
    expect(await installDesktopApp({
      bundle: installed,
      userHome: root,
    })).toBe(installed)
    await expect(installDesktopApp({
      bundle,
      userHome: root,
    })).rejects.toThrow()
  },
)
