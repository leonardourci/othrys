const unfinished = new Set<unknown>()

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
