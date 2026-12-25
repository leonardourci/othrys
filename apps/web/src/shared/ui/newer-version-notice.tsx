import { useNewerVersion } from '#web-shared/newer-version.ts'
import { Button } from './controls.tsx'
import { StatusNotice } from './status-message.tsx'

export function NewerVersionNotice() {
  return useNewerVersion() && (
    <StatusNotice role="status">
      A newer version of Othrys is ready. It loads once what you typed is saved.
      <Button variant="surface" onClick={() => location.reload()}>Load now</Button>
    </StatusNotice>
  )
}
