import type { Session } from 'electron'

export function limitPermissions({
  session,
  origin,
}: {
  session: Pick<Session, 'setPermissionRequestHandler' | 'setPermissionCheckHandler'>
  origin(): string | undefined
}) {
  const trusted = ({ url }: { url: string }) => {
    try {
      return new URL(url).origin === origin()
    } catch {
      return false
    }
  }

  // eslint-disable-next-line othrys/object-params -- Electron owns this signature.
  session.setPermissionRequestHandler((
    _contents,
    permission,
    answer,
    details,
  ) => {
    const audioOnly = 'mediaTypes' in details && details.mediaTypes?.length === 1 && details.mediaTypes[0] === 'audio'
    const microphone = permission === 'media' && audioOnly && trusted({ url: details.requestingUrl })
    answer(permission === 'clipboard-sanitized-write' || microphone)
  })
  // eslint-disable-next-line othrys/object-params -- Electron owns this signature.
  session.setPermissionCheckHandler((
    _contents,
    permission,
    requestingOrigin,
    details,
  ) =>
    permission === 'media' && details.mediaType === 'audio' && trusted({ url: requestingOrigin }))
}
