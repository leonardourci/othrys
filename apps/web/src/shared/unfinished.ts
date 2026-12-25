const unfinished = new Set<unknown>()

// Work only this open page holds, such as a dictation or typed text no file has yet.
export const hasUnfinished = () => unfinished.size > 0

export function markUnfinished({
  owner,
  finished,
}: {
  owner: unknown
  finished: boolean
}) {
  if (finished) {
    unfinished.delete(owner)
  } else {
    unfinished.add(owner)
  }
}
