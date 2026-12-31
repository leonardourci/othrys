import { createHash } from 'node:crypto'
import { runProcess } from '#app/run-process.ts'
import { log } from '#diagnostics/diagnostics.ts'

const ICON_SIDE = 64
const APP_FOLDER = /^(.+?\.app)\//
const PROGRAM_MS = 10_000
// The Mac draws each app's icon itself, as in the Finder. It opens no window and needs no permission.
const DRAW_ICON = `ObjC.import('AppKit')
function run([path, size]) {
  const side = Number(size)
  const icon = $.NSWorkspace.sharedWorkspace.iconForFile(path)
  const picture = $.NSBitmapImageRep.alloc.initWithBitmapDataPlanesPixelsWidePixelsHighBitsPerSampleSamplesPerPixelHasAlphaIsPlanarColorSpaceNameBytesPerRowBitsPerPixel(null, side, side, 8, 4, true, false, $.NSCalibratedRGBColorSpace, 0, 0)
  $.NSGraphicsContext.setCurrentContext($.NSGraphicsContext.graphicsContextWithBitmapImageRep(picture))
  icon.drawInRectFromRectOperationFraction($.NSMakeRect(0, 0, side, side), $.NSZeroRect, $.NSCompositingOperationCopy, 1)
  return ObjC.unwrap(picture.representationUsingTypeProperties($.NSBitmapImageFileTypePNG, $.NSDictionary.dictionary).base64EncodedStringWithOptions(0))
}`

const icons = new Map<string, Buffer>()

const idOf = ({ folder }: { folder: string }) => createHash('sha256').update(folder)
  .digest('hex')
  .slice(
    0,
    16,
  )

async function output({
  command,
  args,
}: {
  command: string
  args: string[]
}): Promise<string | undefined> {
  const {
    status,
    stdout,
  } = await runProcess({
    command,
    args,
    timeout: PROGRAM_MS,
    cacheMs: 0,
  })

  return status === 0 ? stdout.trim() : undefined
}

export const iconOf = ({ id }: { id: string }) => icons.get(id)

// The id of the app's icon, read once for each app and kept in memory.
export async function readIcon({ pid }: { pid: number }): Promise<string | undefined> {
  if (process.platform !== 'darwin') {
    return undefined
  }

  const program = await output({
    command: '/bin/ps',
    args: [
      '-o',
      'comm=',
      '-p',
      String(pid),
    ],
  })
  const folder = APP_FOLDER.exec(program ?? '')?.[1]

  if (!folder) {
    return undefined
  }

  const id = idOf({ folder })

  if (icons.has(id)) {
    return id
  }

  const picture = await output({
    command: '/usr/bin/osascript',
    args: [
      '-l',
      'JavaScript',
      '-e',
      DRAW_ICON,
      folder,
      String(ICON_SIDE),
    ],
  })

  if (!picture) {
    log({
      operation: 'computer.icon',
      level: 'warn',
    })

    return undefined
  }

  icons.set(
    id,
    Buffer.from(
      picture,
      'base64',
    ),
  )

  return id
}
