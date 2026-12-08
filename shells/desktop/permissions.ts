import type { Session } from 'electron'

export function limitPermissions({ session }: { session: Pick<Session, 'setPermissionRequestHandler' | 'setPermissionCheckHandler'> }) {
  // eslint-disable-next-line othrys/object-params -- Electron owns this signature.
  session.setPermissionRequestHandler((
    _contents,
    permission,
    answer,
  ) => answer(permission === 'clipboard-sanitized-write'))
  session.setPermissionCheckHandler(() => false)
}
