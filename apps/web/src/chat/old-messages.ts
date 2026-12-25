import type { ThreadEntry, ThreadPage } from '#titan/transcripts-read.ts'

export const ROWS_BEFORE_LETTING_GO = 100
const KEPT_ROWS = 100
const KEPT_SCREENS = 8
const ROW_IN_USE = ':focus-within, :has(.comment-card, .disclosure[open], .trace[data-opened])'

// A hidden chat has no heights, so only the row count and the rows in use decide there.
function idsAboveKeptRows({ scroller }: { scroller: HTMLElement }): Set<string | undefined> {
  const keptFrom = scroller.getBoundingClientRect().bottom - KEPT_SCREENS * scroller.clientHeight
  const rows = [...scroller.querySelectorAll<HTMLElement>('[data-entry-id]')]
  const firstKept = rows.findIndex(row => row.getBoundingClientRect().bottom > keptFrom
    || row.closest('.message-row')?.matches(ROW_IN_USE))
  const above = firstKept === -1 ? rows : rows.slice(
    0,
    firstKept,
  )

  return new Set(above.map(row => row.dataset.entryId))
}

export function oldestKeptEntry({
  page,
  scroller,
}: {
  page: ThreadPage
  scroller: HTMLElement
}): ThreadEntry | undefined {
  const above = idsAboveKeptRows({ scroller })
  const shown = page.conversation?.entries ?? page.entries
  const newestAbove = shown.findLast(entry => above.has(entry.id) || above.has(entry.messageId))?.at

  if (newestAbove === undefined) {
    return undefined
  }

  return page.entries.slice(
    0,
    -KEPT_ROWS,
  ).findLast(entry => entry.at !== undefined && entry.at <= newestAbove)
}
