import type { ToolResult } from './driver-link.ts'

export const CUT_LIST = 'Partial accessibility context'
const VIEW = /^Current view \d+/
const WINDOW_LISTS = /^(?:Windows|Apps with visible windows[^:]*): /
const MENU_BAR = /^- (?:\[\d+\] )?AXMenuBar\b/
const OUTERMOST_ROW = /^- (?:\[\d+\] )?AX[A-Z]/

// KEEP: The driver names other windows in what it says before the view: the list of all of them, and in a refused key the one that has the keyboard, each title in quotes. A title can hold line breaks, so a line that begins inside a quote goes whole.
function saidBefore({ lines }: { lines: string[] }): string[] {
  let isInQuote = false

  return lines.flatMap(line => {
    const [
      outside = '',
      ...quoted
    ] = line.split('"')
    const beganInQuote = isInQuote
    isInQuote = beganInQuote !== (quoted.length % 2 === 1)

    return beganInQuote || WINDOW_LISTS.test(line) ? [] : [outside]
  })
}

// KEEP: While its owner has the Window menu open, the list holds the title of every window of the app. An agent cannot use the menu bar anyway. A title can hold line breaks, so the menu bar ends only where the next outermost row begins. The line that says the list was cut stays, as a bare marker, since the rules need to know it.
function withoutMenuBar({ lines }: { lines: string[] }): string[] {
  let isInBar = false

  return lines.flatMap(line => {
    if (OUTERMOST_ROW.test(line)) {
      isInBar = MENU_BAR.test(line)
    }

    if (!isInBar) {
      return [line]
    }

    return line.startsWith(CUT_LIST) ? [CUT_LIST] : []
  })
}

const textPassedOn = ({ text }: { text: string }) => {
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
    ...withoutMenuBar({ lines: lines.slice(start) }),
  ].join('\n')
}

// KEEP: Everything the driver says about a window goes through here before anything else reads it, so nothing of another window is left to pass on by mistake.
export const ofItsWindow = ({ result }: { result: ToolResult }): ToolResult => {
  const hasView = result.content.some(({ text = '' }) => text.split('\n').some(line => VIEW.test(line)))

  // KEEP: A picture without a view is one the driver took after an interruption, maybe of a window that just came up.
  const parts = result.content.filter(({ text }) => text !== undefined || hasView)

  return {
    isError: result.isError,
    _meta: result._meta,
    content: parts.map(part => part.text === undefined ? part : {
      type: part.type,
      text: textPassedOn({ text: part.text }),
    }),
  }
}
