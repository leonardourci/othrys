// Runs for: apps/desktop, apps/mobile, apps/server/setup, apps/server/upgrade, scripts/desktop
import { desktopProfile } from '../apps/desktop/profile.ts'
import { expect, onTestFinished, test, vi } from 'vitest'
import { cp, mkdir, mkdtemp, readdir, readFile, readlink, rmdir, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { replaceDesktopApp } from '../apps/desktop/install.ts'
import { EventEmitter } from 'node:events'
import { desktopUpdates, updateFeed } from '../apps/desktop/updates.ts'
import { prepareRelease, releaseManifests } from '../scripts/desktop/release-manifests.ts'
import { runUpgrade } from '#upgrade/runner.ts'
import { building, upgradeFolder } from './setup/upgrade.ts'
import { until } from './setup/othrys.ts'
import { existsSync } from 'node:fs'

const root = () => mkdtemp(join(
  process.env.TMPDIR!,
  'distribution-',
))

const shellPath = ({ path }: { path: string }) => `'${path.replaceAll(
  "'",
  "'\\''",
)}'`

test(
  'app refresh replaces an existing app with its symlinks and leaves a missing installation absent',
  async () => {
    const directory = await root()
    const bundle = join(
      directory,
      'source.app',
    )
    const installed = join(
      directory,
      'Othrys.app',
    )
    await mkdir(bundle)
    await writeFile(
      join(
        bundle,
        'version',
      ),
      'new',
    )
    await symlink(
      'version',
      join(
        bundle,
        'current',
      ),
    )
    expect(await replaceDesktopApp({
      bundle,
      installed,
    })).toBe(false)
    await mkdir(installed)
    await writeFile(
      join(
        installed,
        'version',
      ),
      'old',
    )
    await expect(replaceDesktopApp({
      bundle,
      installed,
    })).rejects.toThrow()
    const resources = join(
      installed,
      'Contents/Resources/app',
    )
    await mkdir(
      resources,
      { recursive: true },
    )
    await writeFile(
      join(
        resources,
        'package.json',
      ),
      JSON.stringify({ name: 'othrys-desktop' }),
    )
    await cp(
      join(
        installed,
        'Contents',
      ),
      join(
        bundle,
        'Contents',
      ),
      { recursive: true },
    )
    expect(await replaceDesktopApp({
      bundle,
      installed,
    })).toBe(true)
    expect(await readFile(
      join(
        installed,
        'current',
      ),
      'utf8',
    )).toBe('new')
    expect(await readlink(join(
      installed,
      'current',
    ))).toBe('version')
    await expect(replaceDesktopApp({
      bundle: join(
        directory,
        'missing',
      ),
      installed,
    })).rejects.toThrow()
    expect(await readFile(
      join(
        installed,
        'version',
      ),
      'utf8',
    )).toBe('new')
  },
)

test(
  'release metadata selects each architecture zip and records its bytes and checksum without publishing',
  async () => {
    const directory = await root()

    for (const architecture of [
      'arm64',
      'x64',
    ]) {
      await writeFile(
        join(
          directory,
          `Othrys-mac-${architecture}.zip`,
        ),
        architecture,
      )
    }

    const manifests = await releaseManifests({
      directory,
      version: '1.2.3',
      baseUrl: 'https://github.com/leonardourci/othrys/releases/download/v1.2.3',
    })
    expect(manifests).toHaveLength(2)

    for (const architecture of [
      'arm64',
      'x64',
    ]) {
      const manifest = JSON.parse(await readFile(
        join(
          directory,
          `Othrys-mac-${architecture}.json`,
        ),
        'utf8',
      ))
      expect(manifest).toMatchObject({
        currentRelease: '1.2.3',
        releases: [
          {
            version: '1.2.3',
            updateTo: {
              url: `https://github.com/leonardourci/othrys/releases/download/v1.2.3/Othrys-mac-${architecture}.zip`,
              size: architecture.length,
              sha256: createHash('sha256').update(architecture)
                .digest('hex'),
            },
          },
        ],
      })
    }

    await writeFile(
      join(
        directory,
        'Othrys-mac-x64.zip',
      ),
      '',
    )
    await expect(releaseManifests({
      directory,
      version: '1.2.4',
      baseUrl: 'https://github.com/leonardourci/othrys/releases/download/v1.2.4',
    })).rejects.toThrow('Empty Mac update archive: Othrys-mac-x64.zip')
    const armManifest = JSON.parse(await readFile(
      join(
        directory,
        'Othrys-mac-arm64.json',
      ),
      'utf8',
    ))
    expect(armManifest.currentRelease).toBe('1.2.3')
  },
)

test(
  'release downloads carry the version while the Mac updater files keep their names',
  async () => {
    const directory = await root()

    for (const name of [
      'Othrys-mac-arm64.dmg',
      'Othrys-mac-x64.dmg',
      'Othrys-linux-arm64.AppImage',
      'Othrys-linux-x64.AppImage',
      'Othrys-mac-arm64.zip',
      'Othrys-mac-x64.zip',
    ]) {
      await writeFile(
        join(
          directory,
          name,
        ),
        name,
      )
    }

    await prepareRelease({
      directory,
      version: '1.2.3',
      baseUrl: 'https://github.com/leonardourci/othrys/releases/download/v1.2.3',
    })
    expect((await readdir(directory)).sort()).toEqual([
      'Othrys-1.2.3-linux-arm64.AppImage',
      'Othrys-1.2.3-linux-x64.AppImage',
      'Othrys-1.2.3-mac-arm64.dmg',
      'Othrys-1.2.3-mac-x64.dmg',
      'Othrys-mac-arm64.json',
      'Othrys-mac-arm64.zip',
      'Othrys-mac-x64.json',
      'Othrys-mac-x64.zip',
    ])
  },
)

test(
  'release preparation preserves input files when an installer is missing, a directory, or empty',
  async () => {
    const directory = await root()
    const prepare = () => prepareRelease({
      directory,
      version: '1.2.3',
      baseUrl: 'https://github.com/leonardourci/othrys/releases/download/v1.2.3',
    })
    const downloads = [
      'Othrys-linux-arm64.AppImage',
      'Othrys-mac-arm64.dmg',
      'Othrys-mac-arm64.zip',
      'Othrys-mac-x64.dmg',
      'Othrys-mac-x64.zip',
    ]

    for (const name of downloads) {
      await writeFile(
        join(
          directory,
          name,
        ),
        name,
      )
    }

    const missing = 'Othrys-linux-x64.AppImage'
    const installer = join(
      directory,
      missing,
    )
    await expect(prepare()).rejects.toThrow(missing)
    expect((await readdir(directory)).sort()).toEqual(downloads)
    await mkdir(installer)
    await expect(prepare()).rejects.toThrow(`Expected a nonempty release download: ${missing}`)
    const filesWithInstaller = [
      downloads[0],
      missing,
      ...downloads.slice(1),
    ]
    expect((await readdir(directory)).sort()).toEqual(filesWithInstaller)
    await rmdir(installer)
    await writeFile(
      installer,
      '',
    )
    await expect(prepare()).rejects.toThrow(`Expected a nonempty release download: ${missing}`)
    expect((await readdir(directory)).sort()).toEqual(filesWithInstaller)
  },
)

test(
  'release preparation refuses to overwrite a versioned installer',
  async () => {
    const directory = await root()
    const files = [
      'Othrys-linux-arm64.AppImage',
      'Othrys-linux-x64.AppImage',
      'Othrys-mac-arm64.dmg',
      'Othrys-mac-arm64.zip',
      'Othrys-mac-x64.dmg',
      'Othrys-mac-x64.zip',
    ]

    for (const name of files) {
      await writeFile(
        join(
          directory,
          name,
        ),
        name,
      )
    }

    const destination = 'Othrys-1.2.3-linux-x64.AppImage'
    const caseInsensitive = existsSync(join(
      directory,
      'OTHRYS-LINUX-X64.APPIMAGE',
    ))
    const existingName = caseInsensitive ? destination.toUpperCase() : destination
    const existingInstaller = join(
      directory,
      existingName,
    )
    await writeFile(
      existingInstaller,
      'existing installer',
    )

    await expect(prepareRelease({
      directory,
      version: '1.2.3',
      baseUrl: 'https://github.com/leonardourci/othrys/releases/download/v1.2.3',
    })).rejects.toThrow('Release download already exists: Othrys-1.2.3-linux-x64.AppImage')
    expect((await readdir(directory)).sort()).toEqual([
      existingName,
      ...files,
    ].sort())
    expect(await readFile(
      existingInstaller,
      'utf8',
    )).toBe('existing installer')
  },
)

test.each([
  { status: 403 },
  { status: 429 },
])(
  'a rate-limited Canary update check ($status) stays nonfatal and can retry',
  async ({ status }) => {
    const warning = vi.spyOn(
      console,
      'warn',
    ).mockImplementation(() => {})

    try {
      expect(await updateFeed({
        channel: 'canary',
        architecture: 'arm64',
        request: async () => new Response(
          null,
          { status },
        ),
      })).toBeUndefined()
      expect(warning).toHaveBeenCalledWith(expect.stringContaining('retry later'))
      expect(await updateFeed({
        channel: 'canary',
        architecture: 'arm64',
        request: async () => Response.json([
          {
            draft: false,
            prerelease: true,
            assets: [
              {
                name: 'Othrys-mac-arm64.json',
                browser_download_url: 'https://github.com/leonardourci/othrys/releases/download/v1.2.4-canary.1/Othrys-mac-arm64.json',
              },
            ],
          },
        ]),
      })).toContain('v1.2.4-canary.1')
    } finally {
      warning.mockRestore()
    }
  },
)

test(
  'stable ignores prereleases and drafts while canary opts in, with architecture-specific feeds',
  async () => {
    const release = ({
      tag,
      prerelease = false,
      draft = false,
    }: {
      tag: string
      prerelease?: boolean
      draft?: boolean
    }) => ({
      draft,
      prerelease,
      assets: [
        'arm64',
        'x64',
      ].map(architecture => ({
        name: `Othrys-mac-${architecture}.json`,
        browser_download_url: `https://github.com/leonardourci/othrys/releases/download/${tag}/Othrys-mac-${architecture}.json`,
      })),
    })

    const stableRequest = vi.fn<typeof fetch>()
    stableRequest.mockImplementation(async () => {
      const url = String(stableRequest.mock.lastCall?.[0])

      if (url.startsWith('https://api.github.com/')) {
        return new Response(
          null,
          { status: 403 },
        )
      }

      expect(url).toBe('https://github.com/leonardourci/othrys/releases/latest/download/Othrys-mac-arm64.json')

      return Response.json({ currentRelease: '1.2.3' })
    })
    const request: typeof fetch = async () => Response.json([
      release({
        tag: 'draft',
        draft: true,
      }),
      release({
        tag: 'v1.2.4-canary.1',
        prerelease: true,
      }),
      release({ tag: 'v1.2.3' }),
    ])

    expect(await updateFeed({
      channel: 'stable',
      architecture: 'arm64',
      request: stableRequest,
    })).toBe('https://github.com/leonardourci/othrys/releases/download/v1.2.3/Othrys-mac-arm64.json')
    expect(await updateFeed({
      channel: 'stable',
      architecture: 'arm64',
      request: async () => new Response(
        null,
        { status: 404 },
      ),
    })).toBeUndefined()
    expect(await updateFeed({
      channel: 'canary',
      architecture: 'x64',
      request,
    })).toContain('/v1.2.4-canary.1/Othrys-mac-x64.json')
    await expect(updateFeed({
      channel: 'stable',
      architecture: 'arm64',
      request: async () => Response.json({ currentRelease: '1.2.4-canary.1' }),
    })).rejects.toThrow('Invalid stable Mac update version')
    await expect(updateFeed({
      channel: 'stable',
      architecture: 'arm64',
      request: async () => Response.json(null),
    })).rejects.toThrow('Invalid stable Mac update version')
    await expect(updateFeed({
      channel: 'stable',
      architecture: 'arm64',
      request: async () => Response.json({}),
    })).rejects.toThrow('Invalid stable Mac update version')
    await expect(updateFeed({
      channel: 'stable',
      architecture: 'arm64',
      request: async () => Response.json({ currentRelease: 123 }),
    })).rejects.toThrow('Invalid stable Mac update version')
    await expect(updateFeed({
      channel: 'stable',
      architecture: 'universal',
      request,
    })).rejects.toThrow()
    await expect(updateFeed({
      channel: 'canary',
      architecture: 'arm64',
      request: async () => Response.json([
        {
          draft: false,
          prerelease: false,
          assets: [
            {
              name: 'Othrys-mac-arm64.json',
              browser_download_url: 'https://evil.example/feed',
            },
          ],
        },
      ]),
    })).rejects.toThrow('Unexpected')
  },
)

test.skipIf(process.platform !== 'darwin')(
  'source upgrades refresh the app only when opted in and after the new server build',
  async () => {
    const directory = await root()
    const folder = upgradeFolder({ root: directory })
    const refreshed = join(
      directory,
      'refreshed.txt',
    )
    const disabledRefresh = join(
      directory,
      'disabled-refresh.txt',
    )
    folder.publish({
      files: {
        'build.sh': building({ version: 'two' }),
        'shell:refresh.sh': `test -f built.txt || exit 1\ncp built.txt ${shellPath({ path: refreshed })}\n`,
      },
      message: 'update',
    })
    const result = await runUpgrade({
      root: folder.install,
      channel: 'canary',
      refreshDesktop: true,
    })
    expect(result.state).toBe('upgraded')
    expect(await readFile(
      refreshed,
      'utf8',
    )).toBe('two\n')

    folder.publish({
      files: {
        'build.sh': building({ version: 'three' }),
        'shell:refresh.sh': 'echo "Applications is read-only" >&2\nexit 1\n',
      },
      message: 'update with unavailable app refresh',
    })
    const refreshFailed = await runUpgrade({
      root: folder.install,
      channel: 'canary',
      refreshDesktop: true,
    })
    expect(refreshFailed.state).toBe('upgraded')
    expect(refreshFailed.reasons?.join('\n')).toContain('Applications is read-only')
    expect(folder.built()).toBe('three')

    folder.publish({
      files: {
        'build.sh': building({ version: 'four' }),
        'shell:refresh.sh': `touch ${shellPath({ path: disabledRefresh })}\n`,
      },
      message: 'update with app refresh disabled',
    })
    const refreshDisabled = await runUpgrade({
      root: folder.install,
      channel: 'canary',
    })
    expect(refreshDisabled.state).toBe('upgraded')
    expect(existsSync(disabledRefresh)).toBe(false)
  },
)

test.skipIf(process.platform !== 'darwin')(
  'cancelling an upgrade during app refresh stops and rolls back the source upgrade',
  async () => {
    const directory = await root()
    const folder = upgradeFolder({ root: directory })
    const refreshing = join(
      directory,
      'refreshing.txt',
    )
    const refreshReleased = join(
      directory,
      'refresh-released.txt',
    )
    folder.publish({
      files: {
        'build.sh': building({ version: 'two' }),
        'shell:refresh.sh': `touch ${shellPath({ path: refreshing })}\nwhile [ ! -f ${shellPath({ path: refreshReleased })} ]; do sleep 0.05; done\n`,
      },
      message: 'refresh after build',
    })
    const controller = new AbortController()
    const upgrade = runUpgrade({
      root: folder.install,
      channel: 'canary',
      refreshDesktop: true,
      signal: controller.signal,
    })
    onTestFinished(async () => {
      controller.abort()
      await writeFile(
        refreshReleased,
        '',
      )
      await upgrade
    })
    await until({
      what: 'app refresh started',
      check: () => existsSync(refreshing),
    })
    controller.abort()
    expect((await upgrade).state).toBe('stopped')
    expect(folder.built()).toBe('one')
  },
)

test(
  'Mac updates stay off without opt-in and a signing identity, then install a downloaded update only between turns',
  async () => {
    const events = new EventEmitter()
    let enabled = false
    let requests = 0
    let installs = 0
    let serviceUpdates = 0
    let idle = false
    let disableDuringRequest = false
    let channel = 'stable'
    let changeChannelWhileCheckingIdle = false
    let holdDownload = false

    const request = vi.fn<typeof fetch>()
    request.mockImplementation(async () => {
      requests++

      if (disableDuringRequest) {
        enabled = false
      }

      const url = String(request.mock.lastCall?.[0])

      if (url.includes('/releases/latest/download/')) {
        return Response.json({ currentRelease: '1.2.3' })
      }

      return Response.json([
        {
          draft: false,
          prerelease: false,
          assets: [
            {
              name: 'Othrys-mac-arm64.json',
              browser_download_url: 'https://github.com/leonardourci/othrys/releases/download/v1.2.3/Othrys-mac-arm64.json',
            },
          ],
        },
      ])
    })

    const updater = {
      on: vi.fn().mockImplementation(events.on.bind(events)),
      setFeedURL: ({ url }: { url: string }) => {
        expect(url).toContain('arm64.json')
      },
      checkForUpdates: vi.fn(() => {
        if (!holdDownload) {
          events.emit('update-downloaded')
        }
      }),
    }
    const options = {
      updater,
      architecture: 'arm64',
      settings: async () => ({
        enabled,
        channel,
      }),
      idle: async () => {
        if (changeChannelWhileCheckingIdle) {
          channel = 'canary'
        }

        return idle
      },
      install: () => {
        installs++
      },
      updateService: async () => {
        serviceUpdates++

        if (serviceUpdates === 1) {
          throw new Error('The running service does not expose the update endpoint')
        }
      },
      request,
    }
    const unsigned = desktopUpdates({
      ...options,
      signed: false,
    })
    await unsigned.check()
    enabled = true
    await unsigned.check()
    expect(requests).toBe(0)
    expect(serviceUpdates).toBe(0)
    unsigned.close()
    events.removeAllListeners()
    const signed = desktopUpdates({
      ...options,
      signed: true,
    })
    onTestFinished(signed.close)
    enabled = false
    await signed.check()
    expect(requests).toBe(0)
    enabled = true
    disableDuringRequest = true
    await signed.check()
    expect(requests).toBe(1)
    expect(updater.checkForUpdates).not.toHaveBeenCalled()
    disableDuringRequest = false
    enabled = true
    await signed.check()
    expect(requests).toBe(2)
    await signed.check()
    expect(installs).toBe(0)
    idle = true
    changeChannelWhileCheckingIdle = true
    await signed.check()
    expect(installs).toBe(0)
    changeChannelWhileCheckingIdle = false
    holdDownload = true
    await signed.check()
    channel = 'stable'
    await signed.check()
    expect(installs).toBe(0)
    events.emit('update-not-available')
    await signed.check()
    expect(installs).toBe(1)
  },
)

test(
  'Finder and default-home refresh share existing browser data while custom homes stay isolated',
  () => {
    const standard = '/profiles/existing-browser-data'
    const userHome = '/users/trial'
    expect(desktopProfile({
      userHome,
      standard,
    })).toBe(standard)
    expect(desktopProfile({
      home: '/users/trial/.othrys',
      userHome,
      standard,
    })).toBe(standard)
    expect(desktopProfile({
      home: '/users/trial/.othrys/../.othrys/',
      userHome,
      standard,
    })).toBe(standard)
    expect(desktopProfile({
      home: '/trials/one',
      userHome,
      standard,
    })).toBe('/trials/one/desktop')
    expect(desktopProfile({
      home: '/trials/two',
      userHome,
      standard,
    })).toBe('/trials/two/desktop')
  },
)
