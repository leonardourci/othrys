import { expect, test, vi } from 'vitest'
import { connectionRequest } from '../ui/src/shell/connection.ts'
import { archiveDesktop } from '../scripts/shells/archive-desktop.ts'
import { limitPermissions } from '../shells/desktop/permissions.ts'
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
  'the desktop permission policy permits only sanitized clipboard write requests',
  () => {
    const setPermissionRequestHandler = vi.fn<Session['setPermissionRequestHandler']>()
    const setPermissionCheckHandler = vi.fn<Session['setPermissionCheckHandler']>()
    limitPermissions({
      session: {
        setPermissionRequestHandler,
        setPermissionCheckHandler,
      },
    })
    const request = setPermissionRequestHandler.mock.lastCall?.[0]
    const check = setPermissionCheckHandler.mock.lastCall?.[0]

    if (!request || !check) {
      throw new Error('Desktop permission handlers were not registered.')
    }

    for (const [
      permission,
      allowed,
    ] of [
        [
          'clipboard-sanitized-write',
          true,
        ],
        [
          'clipboard-read',
          false,
        ],
        [
          'media',
          false,
        ],
      ] as const) {
      const answer = vi.fn<(allowed: boolean) => void>()
      request(
        {} as WebContents,
        permission,
        answer,
        {} as PermissionRequest,
      )
      expect(answer).toHaveBeenCalledExactlyOnceWith(allowed)
    }

    expect(check(
      null,
      'clipboard-sanitized-write',
      '',
      {} as PermissionCheckHandlerHandlerDetails,
    )).toBe(false)
  },
)
