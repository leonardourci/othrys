import { z } from 'zod'
import { isBrowser } from './never-open.ts'

const ACCENTS = /\p{Diacritic}/gu
const SMALLEST_SIDE = 60
const FEWEST_LETTERS = 4
// KEEP: Cmd+N opens a window in these. Elsewhere it may write a note, a message or an event.
const OPENS_WINDOWS = /^(?:terminal|iterm2?|ghostty|warp|finder|textedit)$/i
const APP_LIST = /^Apps with visible windows, frontmost first: (\[.*\])\. (Selected: [^\n]*)$/m
const WINDOW_LIST = /^Windows: (\{.*\})$/m

const WINDOWS = z.array(z.object({
  window_id: z.number(),
  title: z.string().default(''),
  is_on_screen: z.boolean().default(true),
  layer: z.number().default(0),
  bounds: z.object({
    x: z.number(),
    y: z.number(),
    width: z.number(),
    height: z.number(),
  }),
}))
const APPS = z.array(z.object({
  name: z.string(),
  pid: z.number().default(0),
  running: z.boolean().default(false),
  active: z.boolean().default(false),
  bundle_id: z.string().nullish(),
  launch_path: z.string().nullish(),
}))
const LISTED = z.array(z.object({
  app: z.string(),
  pid: z.number(),
  windows: z.array(z.object({
    window_id: z.number(),
    title: z.string(),
  })),
}))

const SIZE = z.tuple([
  z.number().int()
    .positive(),
  z.number().int()
    .positive(),
])

export type AppWindow = z.infer<typeof WINDOWS>[number]
export type KnownApp = z.infer<typeof APPS>[number]

const folded = ({ text }: { text: string }) => text.normalize('NFD').replaceAll(
  ACCENTS,
  '',
)
  .toLowerCase()
  .trim()

// KEEP: Lists of suggestions, tooltips and the like are windows too, and nobody's to choose.
export const windowsIn = ({ data }: { data?: Record<string, unknown> }): AppWindow[] =>
  WINDOWS.parse(data?.windows ?? []).filter(({
    layer,
    bounds,
  }) => layer === 0 && bounds.width > SMALLEST_SIDE && bounds.height > SMALLEST_SIDE)

export const appsIn = ({ data }: { data?: Record<string, unknown> }): KnownApp[] =>
  APPS.parse(data?.apps ?? [])

export const opensWindows = ({ app }: { app: string }) =>
  isBrowser({ app }) || OPENS_WINDOWS.test(app)

const namesOf = ({
  name,
  bundle_id: bundle,
  launch_path: path,
}: KnownApp) => [
  name,
  bundle ?? '',
  path?.split('/').at(-1)
    ?.replace(
      /\.app$/,
      '',
    ) ?? '',
].map(text => folded({ text }))
  .filter(Boolean)

// KEEP: Othrys finds the app itself. Told a name, the driver asks also a running app to open, and macOS then brings back every window its owner hid.
export function appNamed({
  apps,
  name,
}: {
  apps: KnownApp[]
  name: string
}): {
  app?: KnownApp
  close: string[]
} {
  const asked = folded({ text: name }).replace(
    /\.app$/,
    '',
  )
  const named = apps.filter(app => namesOf(app).includes(asked))

  const close = apps.filter(app => namesOf(app).some(known => known.includes(asked)))

  return {
    app: named.find(({ running }) => running) ?? named[0],
    close: close.map(app => app.name),
  }
}

export const readSize = ({ size }: { size: unknown }) => SIZE.safeParse(size).data

export function windowsTitled({
  windows,
  words,
}: {
  windows: AppWindow[]
  words: string
}): AppWindow[] | undefined {
  const asked = folded({ text: words })
  const letters = asked.replaceAll(
    /[^\p{L}\p{N}]/gu,
    '',
  )

  if (letters.length < FEWEST_LETTERS) {
    return undefined
  }

  return windows.filter(({ title }) => folded({ text: title }).includes(asked))
}

export function appsWithoutTitles({
  text,
  isTheirs,
}: {
  text: string
  isTheirs({ window }: { window: number }): boolean
}): string | undefined {
  const [
    line,
    list = '',
    selected,
  ] = APP_LIST.exec(text) ?? []

  if (!line) {
    return undefined
  }

  const apps = LISTED.parse(JSON.parse(list)).map(({
    app,
    pid,
    windows,
  }) => {
    const theirs = windows.filter(({ window_id: window }) => isTheirs({ window }))

    return {
      app,
      pid,
      windows: windows.length,
      ...theirs.length ? { yours: theirs } : {},
    }
  })
  const [
    , rest = '',
  ] = text.split(line)

  return `Apps with visible windows: ${JSON.stringify(apps)}. ${selected}${rest}`
}

export function onlyTheirWindows({
  text,
  isTheirs,
}: {
  text: string
  isTheirs({ window }: { window: number }): boolean
}): string {
  return text.replace(
    WINDOW_LIST,
    (
      _,
      list: string,
    ) => {
      const theirs = Object.entries(JSON.parse(list) as Record<string, unknown>)
        .filter(([window]) => isTheirs({ window: Number(window) }))

      return `Windows: ${JSON.stringify(Object.fromEntries(theirs))}`
    },
  )
}
