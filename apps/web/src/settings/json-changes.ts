// How the typed settings text differs from the saved one, as a note per line of the typed text.
const LONGEST_COMPARED = 1_000_000

// The comma behind an item changes when one is added after it, which is no change of that item.
const content = ({ line }: { line: string }) => line.trimEnd().replace(
  /,$/,
  '',
)

const KEY = /^\s*("(?:[^"\\]|\\.)*")\s*:\s*(.*)$/

function keptPairs({
  saved,
  typed,
}: {
  saved: string[]
  typed: string[]
}): [number, number][] {
  if (saved.length * typed.length > LONGEST_COMPARED) {
    return []
  }

  const lengths = Array.from(
    { length: saved.length + 1 },
    () => new Uint32Array(typed.length + 1),
  )

  for (let i = saved.length - 1; i >= 0; i--) {
    for (let j = typed.length - 1; j >= 0; j--) {
      lengths[i]![j] = saved[i] === typed[j]
        ? lengths[i + 1]![j + 1]! + 1
        : Math.max(
          lengths[i + 1]![j]!,
          lengths[i]![j + 1]!,
        )
    }
  }

  const pairs: [number, number][] = []
  let i = 0
  let j = 0

  while (i < saved.length && j < typed.length) {
    if (saved[i] === typed[j]) {
      pairs.push([
        i,
        j,
      ])
      i++
      j++
    } else if (lengths[i + 1]![j]! >= lengths[i]![j + 1]!) {
      i++
    } else {
      j++
    }
  }

  return pairs
}

function notesOf({
  removed,
  added,
}: {
  removed: string[]
  added: string[]
}): {
  notes: string[]
  gone: number
} {
  const left = [...removed]
  const notes = added.map((
    line,
    index,
  ) => {
    const key = KEY.exec(line)?.[1]
    const same = key
      ? left.findIndex(old => KEY.exec(old)?.[1] === key)
      : removed.length === added.length ? left.indexOf(removed[index]!) : -1

    if (same < 0) {
      return 'new'
    }

    const [old] = left.splice(
      same,
      1,
    )

    return `was ${KEY.exec(old!)?.[2] ?? old!.trim()}`
  })

  return {
    notes,
    gone: left.length,
  }
}

export function changedLines({
  saved,
  typed,
}: {
  saved: string
  typed: string
}): Map<number, string> {
  const before = saved.split('\n').map(line => content({ line }))
  const after = typed.split('\n').map(line => content({ line }))
  let start = 0

  while (start < before.length && start < after.length && before[start] === after[start]) {
    start++
  }

  let beforeEnd = before.length
  let afterEnd = after.length

  while (beforeEnd > start && afterEnd > start && before[beforeEnd - 1] === after[afterEnd - 1]) {
    beforeEnd--
    afterEnd--
  }

  const oldPart = before.slice(
    start,
    beforeEnd,
  )
  const newPart = after.slice(
    start,
    afterEnd,
  )
  const marks = new Map<number, string>()
  let i = 0
  let j = 0

  for (const [
    nextI,
    nextJ,
  ] of [
      ...keptPairs({
        saved: oldPart,
        typed: newPart,
      }),
      [
        oldPart.length,
        newPart.length,
      ],
    ] as [number, number][]) {
    const {
      notes,
      gone,
    } = notesOf({
      removed: oldPart.slice(
        i,
        nextI,
      ),
      added: newPart.slice(
        j,
        nextJ,
      ),
    })

    for (const [
      index,
      note,
    ] of notes.entries()) {
      marks.set(
        start + j + index,
        note,
      )
    }

    if (gone) {
      const above = Math.max(
        0,
        start + nextJ - 1,
      )
      const removal = gone === 1 ? '1 line removed below' : `${gone} lines removed below`
      marks.set(
        above,
        [
          marks.get(above),
          removal,
        ].filter(Boolean).join(', '),
      )
    }

    i = nextI + 1
    j = nextJ + 1
  }

  return marks
}
