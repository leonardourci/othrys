import type { TitanState } from './model.ts'

type EventIds = TitanState['eventIds']

// Copying a Titan's event ids costs tens of milliseconds, so a write reuses the map the write before it replaced. The
// map a Titan holds never gains an id before that id is saved, because a write adds to the other one.
const spares = new WeakMap<EventIds, EventIds>()
const handedOut = new WeakSet<EventIds>()

// A map equal to the held one that a write may add to. A write that fails never returns it, so the next one copies.
export function writableEventIds({ held }: { held: EventIds }): EventIds {
  const writable = spares.get(held) ?? { ...held }
  spares.delete(held)
  handedOut.add(writable)

  return writable
}

// After a write is saved the Titan holds `next`; the map it held before catches up and waits for the following write.
export function recycleEventIds({
  previous,
  next,
  added,
}: {
  previous: EventIds
  next: EventIds
  added: readonly string[]
}): void {
  // A task move replaces the writable map with one holding more than the appended ids, which this cannot catch up with.
  if (previous === next || !handedOut.has(next)) {
    return
  }

  for (const id of added) {
    previous[id] = next[id]!
  }

  spares.set(
    next,
    previous,
  )
}
