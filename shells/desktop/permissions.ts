import type { Session } from 'electron'

export function limitPermissions({ session }: { session: Pick<Session, 'setPermissionRequestHandler' | 'setPermissionCheckHandler'> }) {
  // eslint-disable-next-line othrys/object-params -- Electron owns these positional arguments.
  session.setPermissionRequestHandler((
    _contents,
    permission,
    callback,
  ) => callback(permission === 'clipboard-sanitized-write'))
  session.setPermissionCheckHandler(() => false)
}
