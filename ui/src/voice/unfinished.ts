const unfinished = new Set<object>()

// A recording under way, or a clip whose text has not arrived, lives only in this page.
export const hasUnfinishedDictation = () => unfinished.size > 0

export function markDictation({
  owner,
  finished,
}: {
  owner: object
  finished: boolean
}) {
  if (finished) {
    unfinished.delete(owner)
  } else {
    unfinished.add(owner)
  }
}
