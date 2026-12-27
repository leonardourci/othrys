// Runs for: apps/desktop, apps/mobile, apps/server/setup, scripts/desktop
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { startDesktop, stopDesktop } from '#setup/desktop.ts'
import { serviceFile } from '#setup/service.ts'
import { installLinuxDesktopApp } from '../../apps/desktop/install.ts'
import { editSettings } from '../setup/settings-file.ts'
import { CLI, until } from '../setup/othrys.ts'
import { createServer } from 'node:net'

test(
  'the Linux app installs outside its mount, starts a working service and CLI, and stops only its own unchanged service on request',
  async () => {
    const userHome = homedir()
    const download = join(
      userHome,
      'download',
    )
    mkdirSync(download)
    writeFileSync(
      join(
        download,
        'Othrys',
      ),
      'bundled runtime',
      { mode: 0o755 },
    )
    mkdirSync(
      join(
        download,
        'resources/app/server/dist/setup',
      ),
      { recursive: true },
    )
    writeFileSync(
      join(
        download,
        'resources/app/package.json',
      ),
      JSON.stringify({ name: 'othrys-desktop' }),
    )
    writeFileSync(
      join(
        download,
        'resources/app/server/dist/setup/desktop-entry.js',
      ),
      'runtime entry',
    )
    const appStorage = join(
      userHome,
      'app-storage',
    )
    mkdirSync(appStorage)
    mkdirSync(
      join(
        userHome,
        '.local/share',
      ),
      { recursive: true },
    )
    symlinkSync(
      appStorage,
      join(
        userHome,
        '.local/share/othrys',
      ),
    )
    const installedApp = await installLinuxDesktopApp({
      bundle: download,
      userHome,
    })
    expect(installedApp).toBe(join(
      realpathSync(appStorage),
      'app',
    ))
    writeFileSync(
      join(
        download,
        'Othrys',
      ),
      'another download',
    )
    expect(await installLinuxDesktopApp({
      bundle: download,
      userHome,
    })).toBe(installedApp)
    rmSync(
      download,
      { recursive: true },
    )
    expect(readFileSync(
      join(
        installedApp,
        'Othrys',
      ),
      'utf8',
    )).toBe('bundled runtime')
    expect(await installLinuxDesktopApp({
      bundle: installedApp,
      userHome,
    })).toBe(installedApp)
    const runtime = join(
      installedApp,
      'resources/app/server/dist/setup/desktop-entry.js',
    )
    rmSync(runtime)
    mkdirSync(runtime)
    await expect(installLinuxDesktopApp({
      bundle: installedApp,
      userHome,
    })).rejects.toThrow('is incomplete')
    const bin = join(
      userHome,
      'bin',
    )
    mkdirSync(bin)
    writeFileSync(
      join(
        bin,
        'systemctl',
      ),
      `#!/bin/sh\nexec "${process.execPath}" "${join(
        import.meta.dirname,
        '../setup/fixtures/desktop-systemctl.mjs',
      )}" "$@"\n`,
      { mode: 0o755 },
    )
    process.env.PATH = `${bin}:${process.env.PATH}`
    process.env.ELECTRON_RUN_AS_NODE = '1'
    const reservation = createServer()
    await new Promise<void>(resolve => reservation.listen(
      0,
      '127.0.0.1',
      resolve,
    ))
    const port = (reservation.address() as { port: number }).port
    await new Promise<void>(resolve => reservation.close(() => resolve()))
    const installed = await startDesktop({
      node: process.execPath,
      cli: CLI,
      port,
      platform: 'linux',
    })

    function stopService() {
      try {
        process.kill(
          installed.pid,
          'SIGTERM',
        )
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ESRCH') {
          throw error
        }
      }
    }

    try {
      expect(installed.installed).toBe(true)
      expect(installed.owned).toBe(true)
      const unit = serviceFile({ platform: 'linux' }).path
      const definition = readFileSync(
        unit,
        'utf8',
      )
      expect(definition).toContain('Environment="ELECTRON_RUN_AS_NODE=1"')
      const shim = join(
        userHome,
        '.local/bin/othrys',
      )
      const created = JSON.parse(execFileSync(
        shim,
        [
          'task',
          'create',
          '--title',
          'Linux trial',
          '--brief',
          'Scratch task',
          '--json',
        ],
        { encoding: 'utf8' },
      ))
      expect(created.task).toMatch(/^task-/)
      rmSync(shim)
      const attached = await startDesktop({
        node: '/unused',
        cli: '/unused',
        platform: 'linux',
      })
      expect(attached.pid).toBe(installed.pid)
      expect(attached.installed).toBe(false)
      expect(existsSync(shim)).toBe(true)
      expect(stopDesktop({
        platform: 'linux',
        processDirectory: join(
          userHome,
          'proc',
        ),
      })).toBe(false)
      editSettings({
        change: ({ document }) => {
          document.global.desktopStopOnQuit = true
        },
      })
      writeFileSync(
        join(
          process.env.OTHRYS_HOME!,
          'loaded-unit',
        ),
        'external runtime',
      )
      expect(stopDesktop({
        platform: 'linux',
        processDirectory: join(
          userHome,
          'proc',
        ),
      })).toBe(false)
      writeFileSync(
        join(
          process.env.OTHRYS_HOME!,
          'loaded-unit',
        ),
        definition,
      )
      writeFileSync(
        unit,
        `${definition}\n`,
      )
      expect(stopDesktop({
        platform: 'linux',
        processDirectory: join(
          userHome,
          'proc',
        ),
      })).toBe(false)
      writeFileSync(
        unit,
        definition,
      )
      const proc = join(
        userHome,
        'proc',
        String(installed.pid),
        'cmdline',
      )
      const argumentsBefore = readFileSync(
        proc,
        'utf8',
      )
      writeFileSync(
        proc,
        '/another/runtime\0',
      )
      expect(stopDesktop({
        platform: 'linux',
        processDirectory: join(
          userHome,
          'proc',
        ),
      })).toBe(false)
      writeFileSync(
        proc,
        argumentsBefore,
      )
      const properties = join(
        process.env.OTHRYS_HOME!,
        'show-properties',
      )
      writeFileSync(
        properties,
        `FragmentPath=/another/unit\nNeedDaemonReload=no\nDropInPaths=\nMainPID=${installed.pid}`,
      )
      expect(stopDesktop({
        platform: 'linux',
        processDirectory: join(
          userHome,
          'proc',
        ),
      })).toBe(false)
      writeFileSync(
        properties,
        `FragmentPath=${unit}\nNeedDaemonReload=no\nDropInPaths=/external/override.conf\nMainPID=${installed.pid}`,
      )
      expect(stopDesktop({
        platform: 'linux',
        processDirectory: join(
          userHome,
          'proc',
        ),
      })).toBe(false)
      rmSync(properties)
      expect(stopDesktop({
        platform: 'linux',
        processDirectory: join(
          userHome,
          'proc',
        ),
      })).toBe(true)
      await until({
        what: 'the Linux desktop service to exit',
        check: () => {
          try {
            process.kill(
              installed.pid,
              0,
            )

            return false
          } catch {
            return true
          }
        },
      })
    } finally {
      stopService()
    }
  },
)

test(
  'a Debian installation stays at its package-owned path even when an AppImage runtime already exists',
  async () => {
    const bundle = join(
      homedir(),
      'deb-runtime',
    )
    mkdirSync(
      join(
        bundle,
        'resources/app',
      ),
      { recursive: true },
    )
    writeFileSync(
      join(
        bundle,
        'resources/app/package.json',
      ),
      JSON.stringify({
        name: 'othrys-desktop',
        installation: 'deb',
      }),
    )
    expect(await installLinuxDesktopApp({
      bundle,
      userHome: homedir(),
    })).toBe(realpathSync(bundle))
  },
)
