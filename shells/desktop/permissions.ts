import type { Session } from 'electron'

type PermissionRequestHandler = NonNullable<Parameters<Session['setPermissionRequestHandler']>[0]>
type PermissionCheckHandler = NonNullable<Parameters<Session['setPermissionCheckHandler']>[0]>

export function limitPermissions({
  session,
  origin,
  requestMicrophone,
}: {
  session: Pick<Session, 'setPermissionRequestHandler' | 'setPermissionCheckHandler'>
  origin(): string | undefined
  requestMicrophone(): Promise<boolean>
}) {
  const trusted = ({ url }: { url: string }) => {
    try {
      return new URL(url).origin === origin()
    } catch {
      return false
    }
  }

  session.setPermissionRequestHandler(function () {
    const [
      ,
      permission,
      answer,
      details,
    ] = arguments as IArguments & Parameters<PermissionRequestHandler>
    const audioOnly = 'mediaTypes' in details && details.mediaTypes?.length === 1 && details.mediaTypes[0] === 'audio'
    const microphone = permission === 'media' && audioOnly && trusted({ url: details.requestingUrl })

    if (!microphone) {
      answer(permission === 'clipboard-sanitized-write')

      return
    }

    void requestMicrophone().then(
      granted => answer(granted && trusted({ url: details.requestingUrl })),
      error => {
        console.error(
          'Microphone permission request failed',
          error,
        )
        answer(false)
      },
    )
  })
  session.setPermissionCheckHandler(function () {
    const [
      ,
      permission,
      requestingOrigin,
      details,
    ] = arguments as IArguments & Parameters<PermissionCheckHandler>

    return permission === 'media'
      && details.mediaType === 'audio'
      && trusted({ url: requestingOrigin })
  })
}
