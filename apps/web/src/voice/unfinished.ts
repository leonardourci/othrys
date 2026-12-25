const unfinished = new Set<object>()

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
