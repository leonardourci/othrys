import { runProcess } from '#app/run-process.ts'
import { isAddressField } from './never-open.ts'
import { readRows, rowTextAsDriverWritesIt, type Element } from './steps.ts'

const PAINT_MS = 10_000
// KEEP: Safari gives each bookmark of the bar this id, in every language. It lists the bar after the page, so a long page can cut it off.
const SAFARI_BOOKMARK = 'FavoritesBarButton'
const SAFARI = /^safari\b/i
const PAGE = 'AXWebArea'
const TOOLBAR = 'AXToolbar'
const ROW = /^\s*- (?:\[(\d+)\] )?AX\w+/

// KEEP: From the picture on standard input to one on standard output, so that none is ever a file.
const PAINT = `ObjC.import('AppKit')
function run([top, height, type]) {
  const given = $.NSFileHandle.fileHandleWithStandardInput.readDataToEndOfFile
  const picture = $.NSBitmapImageRep.imageRepWithData($.NSData.alloc.initWithBase64EncodedDataOptions(given, 0))
  const [wide, high] = [picture.pixelsWide, picture.pixelsHigh]
  const canvas = $.NSBitmapImageRep.alloc.initWithBitmapDataPlanesPixelsWidePixelsHighBitsPerSampleSamplesPerPixelHasAlphaIsPlanarColorSpaceNameBytesPerRowBitsPerPixel(null, wide, high, 8, 4, true, false, $.NSCalibratedRGBColorSpace, 0, 0)
  $.NSGraphicsContext.setCurrentContext($.NSGraphicsContext.graphicsContextWithBitmapImageRep(canvas))
  picture.drawInRect($.NSMakeRect(0, 0, wide, high))
  $.NSColor.grayColor.set
  $.NSRectFill($.NSMakeRect(0, high - Math.ceil((Number(top) + Number(height)) * high), wide, Math.ceil(Number(height) * high)))
  const kind = type === 'image/png' ? $.NSBitmapImageFileTypePNG : $.NSBitmapImageFileTypeJPEG
  return ObjC.unwrap(canvas.representationUsingTypeProperties(kind, $.NSDictionary.dictionary).base64EncodedStringWithOptions(0))
}`

// KEEP: As shares of the window's height, since a picture may be larger or smaller than its window.
interface Place {
  top: number
  height: number
}

export interface BookmarksBar {
  rows: Element[]
  place?: Place
}

export const barQuery = ({ app }: { app: string }) => SAFARI.test(app) ? SAFARI_BOOKMARK : undefined

// A list that holds all rows shows by itself whether there is a bar to ask for.
export const mayHoldBar = ({ text }: { text: string }) => text.includes(SAFARI_BOOKMARK)
  || text.includes(`${TOOLBAR} "`)

export function bookmarksBar({ elements }: { elements: Element[] }): BookmarksBar | undefined {
  const byNumber = new Map(elements.map(element => [
    element.element_index,
    element,
  ]))

  const above = ({ element }: { element: Element }): Element[] => {
    const { parent_index: number } = element
    const parent = number === undefined ? undefined : byNumber.get(number)

    return parent ? [
      parent,
      ...above({ element: parent }),
    ] : []
  }

  const addresses = elements.filter(element => {
    const [row] = readRows({ text: rowTextAsDriverWritesIt(element) })

    return row !== undefined && isAddressField(row)
  })
  const aboveAddresses = new Set(addresses.flatMap(element => above({ element })))
  // KEEP: Outside the page a browser on Chromium names only its bars of bookmarks and tab groups. The page may have toolbars of its own.
  const bars = elements.filter(element => element.role === TOOLBAR
    && element.title
    && !aboveAddresses.has(element)
    && !above({ element }).some(({ role }) => role === PAGE))
  const rows = elements.filter(element => element.automation_id?.startsWith(SAFARI_BOOKMARK)
    || bars.includes(element)
    || above({ element }).some(parent => bars.includes(parent)))
  const window = elements.find(({ role }) => role === 'AXWindow')?.frame
  const frames = rows.flatMap(({ frame }) => frame ?? [])

  if (!rows.length) {
    return undefined
  }

  if (!window || !frames.length) {
    return { rows }
  }

  const top = Math.min(...frames.map(({ y }) => y))
  const bottom = Math.max(...frames.map(({
    y,
    h,
  }) => y + h))

  return {
    rows,
    place: {
      top: (top - window.y) / window.h,
      height: (bottom - top) / window.h,
    },
  }
}

const isSame = ({
  line,
  element,
}: {
  line: string
  element: Element
}) => {
  const [seen] = readRows({ text: line })
  const [known] = readRows({ text: rowTextAsDriverWritesIt(element) })

  return seen?.role === known?.role && seen?.label === known?.label
}

export function withoutBar({
  text,
  bar: { rows },
}: {
  text: string
  bar: BookmarksBar
}): string {
  const lines = text.split('\n')
  const numberOf = ({ line }: { line: string }) => Number(ROW.exec(line)?.[1] ?? NaN)
  // KEEP: When the page changed since the look, its rows have other numbers. Then the names decide, which may take a control of the page along.
  const hasMoved = lines.some(line => {
    const known = rows.find(element => element.element_index === numberOf({ line }))

    return known !== undefined && !isSame({
      line,
      element: known,
    })
  })
  let isInBar = false

  return lines.filter(line => {
    if (ROW.test(line)) {
      isInBar = line.includes(`id=${SAFARI_BOOKMARK}`) || rows.some(element => hasMoved
        ? isSame({
          line,
          element,
        })
        : element.element_index === numberOf({ line }))
    }

    return !isInBar
  }).join('\n')
}

export async function paintedOver({
  picture,
  type,
  place: {
    top,
    height,
  },
}: {
  picture: string
  type: string
  place: Place
}): Promise<string | undefined> {
  const {
    status,
    stdout,
  } = await runProcess({
    command: 'osascript',
    args: [
      '-l',
      'JavaScript',
      '-e',
      PAINT,
      String(top),
      String(height),
      type,
    ],
    input: picture,
    timeout: PAINT_MS,
    cacheMs: 0,
  })

  return status === 0 && stdout.trim() ? stdout.trim() : undefined
}
