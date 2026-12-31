import { z } from 'zod'
import { runProcess } from '#app/run-process.ts'
import { parsed } from './parsed.ts'

export interface Box {
  x: number
  y: number
  width: number
  height: number
}

interface Point {
  x: number
  y: number
}

// KEEP: The corners of a window are round, so what lies right behind one is still seen, while the one behind is round there too. Between six apps on macOS 26 a window was drawn from 6 points past the corner of the one in front, and with other roundings from 0.
const OPEN_CORNER = 2
const OWN_CORNER = 6
const PAST_CORNER = 12
const BESIDE = 0.5
const PROGRAM_MS = 5_000

// KEEP: AppKit counts from the lower edge of the first screen, windows from its upper one.
const LIST_SCREENS = `ObjC.import('AppKit')
const frames = $.NSScreen.screens.js.map(screen => screen.frame)
JSON.stringify(frames.map(({ origin, size }) => ({
  x: origin.x,
  y: frames[0].size.height - origin.y - size.height,
  width: size.width,
  height: size.height,
})))`
const SCREENS = z.array(z.object({
  x: z.number(),
  y: z.number(),
  width: z.number(),
  height: z.number(),
}))

export async function screensNow(): Promise<Box[] | undefined> {
  const {
    status,
    stdout,
  } = await runProcess({
    command: 'osascript',
    args: [
      '-l',
      'JavaScript',
      '-e',
      LIST_SCREENS,
    ],
    timeout: PROGRAM_MS,
    cacheMs: 0,
  })

  return status === 0 ? parsed({
    text: stdout,
    schema: SCREENS,
  }) : undefined
}

const right = ({
  x,
  width,
}: Box) => x + width
const bottom = ({
  y,
  height,
}: Box) => y + height

const holds = ({
  box,
  point: {
    x,
    y,
  },
}: {
  box: Box
  point: Point
}) => x >= box.x && x <= right(box) && y >= box.y && y <= bottom(box)

const isInCorner = ({
  box,
  point: {
    x,
    y,
  },
  size,
}: {
  box: Box
  point: Point
  size: number
}) => {
  const fromSide = Math.min(
    x - box.x,
    right(box) - x,
  )
  const fromEdge = Math.min(
    y - box.y,
    bottom(box) - y,
  )

  return fromSide < size && fromEdge < size
}

const hides = ({
  box,
  point,
}: {
  box: Box
  point: Point
}) => holds({
  box,
  point,
}) && !isInCorner({
  box,
  point,
  size: OPEN_CORNER,
})

interface Scene {
  own: Box
  above: Box[]
  screens: Box[]
}

const isOpen = ({
  point,
  above,
  screens,
}: Omit<Scene, 'own'> & { point: Point }) => screens.some(box => holds({
  box,
  point,
})) && !above.some(box => hides({
  box,
  point,
}))

// KEEP: Windows are rectangles, so when anything of one is seen, a point right beside some edge is.
export function isSeen({
  own,
  above,
  screens,
}: Scene): boolean {
  const near = above.filter(box => box.x < right(own)
    && right(box) > own.x
    && box.y < bottom(own)
    && bottom(box) > own.y)
  const boxes = [
    own,
    ...near,
    ...screens,
  ]
  const xs = [
    own.x + own.width / 2,
    ...boxes.flatMap(box => [
      box.x,
      right(box),
    ]).flatMap(edge => [
      edge - BESIDE,
      edge + BESIDE,
    ]),
  ]
  const ys = [
    own.y + own.height / 2,
    ...boxes.flatMap(box => [
      box.y,
      bottom(box),
    ]).flatMap(edge => [
      edge - BESIDE,
      edge + BESIDE,
    ]),
  ]

  return xs.some(x => ys.some(y => {
    const point = {
      x,
      y,
    }

    return holds({
      box: own,
      point,
    }) && !isInCorner({
      box: own,
      point,
      size: OWN_CORNER,
    }) && isOpen({
      point,
      above: near,
      screens,
    })
  }))
}

const shownOf = ({
  own,
  screens,
}: Omit<Scene, 'above'>) => screens.reduce(
  (
    sum,
    screen,
  ) => sum + Math.max(
    0,
    Math.min(
      right(own),
      right(screen),
    ) - Math.max(
      own.x,
      screen.x,
    ),
  ) * Math.max(
    0,
    Math.min(
      bottom(own),
      bottom(screen),
    ) - Math.max(
      own.y,
      screen.y,
    ),
  ),
  0,
)

// The place behind a corner of a window in front where most of this one stays on the screen.
export function spotInSight({
  own,
  above,
  screens,
}: Scene): Box | undefined {
  // KEEP: No window goes above the menu bar, so at an upper corner the two begin at the same height.
  // Right ones come first: past the edge of the screen a picture is black, and there it costs a scrollbar at most.
  const spots = above.flatMap(box => [
    {
      corner: {
        x: right(box) - BESIDE,
        y: box.y + BESIDE,
      },
      x: right(box) - own.width + PAST_CORNER,
      y: box.y,
    },
    {
      corner: {
        x: right(box) - BESIDE,
        y: bottom(box) - BESIDE,
      },
      x: right(box) - own.width + PAST_CORNER,
      y: bottom(box) - own.height + PAST_CORNER,
    },
    {
      corner: {
        x: box.x + BESIDE,
        y: box.y + BESIDE,
      },
      x: box.x - PAST_CORNER,
      y: box.y,
    },
    {
      corner: {
        x: box.x + BESIDE,
        y: bottom(box) - BESIDE,
      },
      x: box.x - PAST_CORNER,
      y: bottom(box) - own.height + PAST_CORNER,
    },
  ]).filter(({ corner: point }) => isOpen({
    point,
    above,
    screens,
  }))
    .map(({
      x,
      y,
    }) => ({
      ...own,
      x,
      y,
    }))

  return spots.toSorted((
    a,
    b,
  ) => shownOf({
    own: b,
    screens,
  }) - shownOf({
    own: a,
    screens,
  }))[0]
}
