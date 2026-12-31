import { applyRuntimeStyle } from '#web-shared/ui/runtime-style.ts'

const heightOf = ({ element }: { element: Element }) => element.getBoundingClientRect().height

const sum = ({ heights }: { heights: number[] }) => heights.reduce(
  (
    total,
    height,
  ) => total + height,
  0,
)

function evenShare({
  room,
  wanted,
}: {
  room: number
  wanted: number[]
}): number {
  const share = room / wanted.length
  const larger = wanted.filter(height => height > share)

  if (!larger.length || larger.length === wanted.length) {
    return share
  }

  const smaller = wanted.filter(height => height <= share)

  return evenShare({
    room: room - sum({ heights: smaller }),
    wanted: larger,
  })
}

function contentHeight({ list }: { list: Element }): number {
  const content = list.firstElementChild

  return content ? heightOf({ element: content }) : 0
}

function listShare({ rows }: { rows: HTMLElement }): number {
  const lists = [...rows.querySelectorAll('.project-list')].filter(list => getComputedStyle(list).maxHeight !== 'none')

  if (!lists.length) {
    return 0
  }

  const {
    paddingTop,
    paddingBottom,
    rowGap,
  } = getComputedStyle(rows)
  const gaps = parseFloat(rowGap) * (rows.children.length - 1)
  const inside = rows.clientHeight - parseFloat(paddingTop) - parseFloat(paddingBottom) - gaps
  const shown = sum({ heights: [...rows.children].map(element => heightOf({ element })) })
  const listed = sum({ heights: lists.map(element => heightOf({ element })) })
  const share = evenShare({
    room: inside - (shown - listed),
    wanted: lists.map(list => contentHeight({ list })),
  })

  return Math.max(
    0,
    Math.floor(share),
  )
}

function holdsList({ node }: { node: Node }): boolean {
  return node instanceof Element && (node.matches('.project-list') || node.querySelector('.project-list') !== null)
}

function changesLists({
  record,
  rows,
}: {
  record: MutationRecord
  rows: HTMLElement
}): boolean {
  return record.target === rows
    || [
      ...record.addedNodes,
      ...record.removedNodes,
    ].some(node => holdsList({ node }))
}

export function shareFreeHeight({ rows }: { rows: HTMLElement }): () => void {
  let applied = 0
  let frame = 0

  const share = () => {
    const next = listShare({ rows })
    const changed = next !== applied

    if (changed) {
      applied = next
      applyRuntimeStyle({
        element: rows,
        values: { projectListShare: `${next}px` },
      })
    }

    return changed
  }

  const sizes = new ResizeObserver(() => {
    if (!share()) {
      return
    }

    // KEEP: the new share resizes the rows it watches, which the browser reports as a page error in the same frame.
    sizes.disconnect()
    cancelAnimationFrame(frame)
    frame = requestAnimationFrame(watch)
  })

  const watch = () => {
    sizes.observe(rows)

    for (const row of rows.children) {
      sizes.observe(row)
    }
  }

  const additions = new MutationObserver(records => {
    if (!records.some(record => record.type === 'attributes' || changesLists({
      record,
      rows,
    }))) {
      return
    }

    share()
    watch()
  })
  share()
  watch()
  additions.observe(
    rows,
    {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: [
        'data-list-sized',
        'hidden',
      ],
    },
  )

  return () => {
    cancelAnimationFrame(frame)
    sizes.disconnect()
    additions.disconnect()
  }
}
