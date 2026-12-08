import type { Session } from 'electron'

export function limitPermissions({ session }: { session: Pick<Session, 'setPermissionRequestHandler' | 'setPermissionCheckHandler'> }) {
  session.setPermissionRequestHandler((...request) => {
    const [
      ,
      permission,
      answer,
    ] = request
    answer(permission === 'clipboard-sanitized-write')
  })
  session.setPermissionCheckHandler(() => false)
}
