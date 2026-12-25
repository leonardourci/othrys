// Runs for: apps/desktop, apps/mobile, apps/server/setup, apps/web/src/shell, scripts/desktop
import { expect, test, vi } from 'vitest'
import { connectionRequest } from '../apps/web/src/shell/connection.ts'
import { archiveDesktop } from '../scripts/desktop/archive-desktop.ts'
import { limitPermissions } from '../apps/desktop/permissions.ts'
import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readlinkSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { PermissionCheckHandlerHandlerDetails, PermissionRequest, Session, WebContents } from 'electron'

test.skipIf(process.platform !== 'darwin')(
  'the Mac download preserves a valid bundle signature and bundle symlinks',
  () => {
    const root = mkdtempSync(join(
      tmpdir(),
      'desktop-',
    ))
    const app = join(
      root,
      'Othrys.app',
    )
    const contents = join(
      app,
      'Contents',
    )
    const executable = join(
      contents,
      'MacOS',
      'Othrys',
    )
    mkdirSync(
      join(
        contents,
        'MacOS',
      ),
      { recursive: true },
    )
    copyFileSync(
      '/usr/bin/true',
      executable,
    )
    writeFileSync(
      join(
        contents,
        'Info.plist',
      ),
      `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>app.othrys.test</string>
<key>CFBundleExecutable</key><string>Othrys</string>
<key>CFBundlePackageType</key><string>APPL</string>
</dict></plist>`,
    )
    mkdirSync(join(
      contents,
      'Resources',
    ))
    writeFileSync(
      join(
        contents,
        'Resources',
        'version',
      ),
      '1',
    )
    symlinkSync(
      'version',
      join(
        contents,
        'Resources',
        'current',
      ),
    )
    expect(() => execFileSync(
      'codesign',
      [
        '--verify',
        '--deep',
        '--strict',
        app,
      ],
      { stdio: 'pipe' },
    )).toThrow()
    const archive = join(
      root,
      'Othrys.zip',
    )
    archiveDesktop({
      app,
      archive,
    })
    const extracted = join(
      root,
      'download',
    )
    execFileSync(
      'ditto',
      [
        '-x',
        '-k',
        archive,
        extracted,
      ],
    )
    const downloadedApp = join(
      extracted,
      'Othrys.app',
    )
    execFileSync(
      'codesign',
      [
        '--verify',
        '--deep',
        '--strict',
        downloadedApp,
      ],
    )
    expect(readlinkSync(join(
      downloadedApp,
      'Contents',
      'Resources',
      'current',
    ))).toBe('version')
    writeFileSync(
      join(
        downloadedApp,
        'Contents',
        'Resources',
        'version',
      ),
      'tampered',
    )
    expect(() => execFileSync(
      'codesign',
      [
        '--verify',
        '--deep',
        '--strict',
        downloadedApp,
      ],
      { stdio: 'pipe' },
    )).toThrow()
  },
)

test(
  'the shell preserves a selected server path and drops query strings and fragments',
  () => {
    const custom = new URL(connectionRequest({ address: '  http://192.0.2.1:4747/titan/example/?token=secret#chat  ' }))
    expect(custom.protocol).toBe('othrys:')
    expect(custom.host).toBe('connect')
    expect(custom.searchParams.get('server')).toBe('http://192.0.2.1:4747/titan/example/')
  },
)

test.each([
  'javascript:alert(1)',
  'file:///etc/passwd',
  'https://user:secret@example.com',
  'not a server',
  'https://localhost/',
].map(address => ({ address })))(
  'the shell refuses an unsafe or invalid server address: $address',
  ({ address }) => expect(() => connectionRequest({ address })).toThrow(),
)

test(
  'the desktop permission policy allows only audio capture from the current Othrys origin',
  async () => {
    const setPermissionRequestHandler = vi.fn<Session['setPermissionRequestHandler']>()
    const setPermissionCheckHandler = vi.fn<Session['setPermissionCheckHandler']>()
    const requestMicrophone = vi.fn(async () => true)
    let origin = 'http://localhost:4747'
    limitPermissions({
      session: {
        setPermissionRequestHandler,
        setPermissionCheckHandler,
      },
      origin: () => origin,
      requestMicrophone,
    })
    const request = setPermissionRequestHandler.mock.lastCall![0]!
    const check = setPermissionCheckHandler.mock.lastCall![0]!
    const contents = {} as WebContents

    for (const item of [
      {
        permission: 'media',
        mediaTypes: ['audio'],
        url: origin,
        allowed: true,
      },
      {
        permission: 'media',
        mediaTypes: ['video'],
        url: origin,
        allowed: false,
      },
      {
        permission: 'media',
        mediaTypes: [
          'audio',
          'video',
        ],
        url: origin,
        allowed: false,
      },
      {
        permission: 'media',
        mediaTypes: [],
        url: origin,
        allowed: false,
      },
      {
        permission: 'media',
        url: origin,
        allowed: false,
      },
      {
        permission: 'media',
        mediaTypes: ['audio'],
        url: 'https://elsewhere.test',
        allowed: false,
      },
      {
        permission: 'media',
        mediaTypes: ['audio'],
        url: 'invalid',
        allowed: false,
      },
      {
        permission: 'clipboard-sanitized-write',
        url: origin,
        allowed: true,
      },
      {
        permission: 'clipboard-read',
        url: origin,
        allowed: false,
      },
      {
        permission: 'display-capture',
        url: origin,
        allowed: false,
      },
    ] as const) {
      const answer = vi.fn()
      request(
        contents,
        item.permission,
        answer,
        {
          requestingUrl: item.url,
          ...('mediaTypes' in item ? { mediaTypes: item.mediaTypes } : {}),
        } as PermissionRequest,
      )
      await expect.poll(() => answer.mock.calls).toEqual([[item.allowed]])
    }

    expect(requestMicrophone).toHaveBeenCalledOnce()

    for (const item of [
      {
        mediaType: 'audio',
        url: origin,
        allowed: true,
      },
      {
        mediaType: 'video',
        url: origin,
        allowed: false,
      },
      {
        mediaType: 'unknown',
        url: origin,
        allowed: false,
      },
      {
        url: origin,
        allowed: false,
      },
      {
        mediaType: 'audio',
        url: 'https://elsewhere.test',
        allowed: false,
      },
    ] as const) {
      expect(check(
        contents,
        'media',
        item.url,
        {
          isMainFrame: true,
          ...('mediaType' in item ? { mediaType: item.mediaType } : {}),
        },
      )).toBe(item.allowed)
    }

    expect(check(
      null,
      'clipboard-sanitized-write',
      origin,
      {} as PermissionCheckHandlerHandlerDetails,
    )).toBe(false)
    const previous = origin
    origin = 'https://new-server.test'
    expect(check(
      contents,
      'media',
      previous,
      {
        isMainFrame: true,
        mediaType: 'audio',
      },
    )).toBe(false)
    expect(check(
      contents,
      'media',
      origin,
      {
        isMainFrame: true,
        mediaType: 'audio',
      },
    )).toBe(true)
  },
)

test.each([
  {
    consent: true,
    changeOrigin: false,
    allowed: true,
  },
  {
    consent: false,
    changeOrigin: false,
    allowed: false,
  },
  {
    consent: true,
    changeOrigin: true,
    allowed: false,
  },
])(
  'desktop microphone capture waits for native consent ($consent, server changed: $changeOrigin)',
  async ({
    consent,
    changeOrigin,
    allowed,
  }) => {
    const setPermissionRequestHandler = vi.fn<Session['setPermissionRequestHandler']>()
    const setPermissionCheckHandler = vi.fn<Session['setPermissionCheckHandler']>()
    const prompt = Promise.withResolvers<boolean>()
    const requestMicrophone = vi.fn(() => prompt.promise)
    let origin = 'https://othrys.test'
    limitPermissions({
      session: {
        setPermissionRequestHandler,
        setPermissionCheckHandler,
      },
      origin: () => origin,
      requestMicrophone,
    })
    const request = setPermissionRequestHandler.mock.lastCall![0]!
    const answer = vi.fn()
    request(
      {} as WebContents,
      'media',
      answer,
      {
        requestingUrl: origin,
        isMainFrame: true,
        mediaTypes: ['audio'],
      },
    )
    expect(requestMicrophone).toHaveBeenCalledOnce()
    expect(answer).not.toHaveBeenCalled()

    if (changeOrigin) {
      origin = 'https://new-server.test'
    }

    prompt.resolve(consent)
    await expect.poll(() => answer.mock.calls).toEqual([[allowed]])
  },
)
