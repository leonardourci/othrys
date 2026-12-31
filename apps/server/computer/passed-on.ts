import type { ToolResult } from './driver-link.ts'

const VIEW = /^Current view \d+/
const WINDOW_LISTS = /^(?:Windows|Apps with visible windows[^:]*): /
const MENU_BAR = /^- (?:\[\d+\] )?AXMenuBar\b/
const MENU_ROW = /^\s*- (?:\[\d+\] )?AXMenu\w*\b/
const BELOW = /^\s+- /

// KEEP: The driver names other windows in what it says before the view: the list of all of them, and in a refused key the one that has the keyboard, each title in quotes.
const saidBefore = ({ lines }: { lines: string[] }) => lines
  .filter(line => !WINDOW_LISTS.test(line))
  .map(line => line.split('"')[0]!)

// KEEP: While its owner has the Window menu open, the list holds the title of every window of the app. An agent cannot use the menu bar anyway.
// A narrowed list shows a menu without the bar it belongs to, so there every menu goes.
function withoutMenuBar({
  lines,
  isNarrowed,
}: {
  lines: string[]
  isNarrowed: boolean
}): string[] {
  if (isNarrowed) {
    return lines.filter(line => !MENU_ROW.test(line))
  }

  const bar = lines.findLastIndex(line => MENU_BAR.test(line))

  if (bar === -1) {
    return lines
  }

  const rest = lines.slice(bar + 1)
  const after = rest.findIndex(line => !BELOW.test(line))

  return [
    ...lines.slice(
      0,
      bar,
    ),
    ...after === -1 ? [] : rest.slice(after),
  ]
}

const textPassedOn = ({
  text,
  isNarrowed,
}: {
  text: string
  isNarrowed: boolean
}) => {
  const lines = text.split('\n')
  const view = lines.findIndex(line => VIEW.test(line))
  const start = view === -1 ? lines.length : view

  return [
    ...saidBefore({
      lines: lines.slice(
        0,
        start,
      ),
    }),
    ...withoutMenuBar({
      lines: lines.slice(start),
      isNarrowed,
    }),
  ].join('\n')
}

// KEEP: Everything the driver says about a window goes through here before anything else reads it, so nothing of another window is left to pass on by mistake.
export const ofItsWindow = ({
  result,
  isNarrowed = false,
}: {
  result: ToolResult
  isNarrowed?: boolean
}): ToolResult => {
  const hasView = result.content.some(({ text = '' }) => text.split('\n').some(line => VIEW.test(line)))

  // KEEP: A picture without a view is one the driver took after an interruption, maybe of a window that just came up.
  const parts = result.content.filter(({ text }) => text !== undefined || hasView)

  return {
    isError: result.isError,
    _meta: result._meta,
    content: parts.map(part => part.text === undefined ? part : {
      type: part.type,
      text: textPassedOn({
        text: part.text,
        isNarrowed,
      }),
    }),
  }
}
