import type { TitanState } from './model.ts'

type EventIds = TitanState['eventIds']

const spareBySavedIds = new WeakMap<EventIds, EventIds>()
const savedIdsByDraft = new WeakMap<EventIds, EventIds>()

export function takeWritableEventIds({ savedIds }: { savedIds: EventIds }): EventIds {
  const draftIds = spareBySavedIds.get(savedIds) ?? { ...savedIds }
  spareBySavedIds.delete(savedIds)
  savedIdsByDraft.set(
    draftIds,
    savedIds,
  )

  return draftIds
}

export function recycleSavedEventIds({
  previousSavedIds,
  savedIds,
  appendedIds,
}: {
  previousSavedIds: EventIds
  savedIds: EventIds
  appendedIds: readonly string[]
}): void {
  if (savedIdsByDraft.get(savedIds) !== previousSavedIds) {
    return
  }

  savedIdsByDraft.delete(savedIds)

  for (const id of appendedIds) {
    const entry = Object.getOwnPropertyDescriptor(
      savedIds,
      id,
    )

    if (!entry) {
      return
    }

    Object.defineProperty(
      previousSavedIds,
      id,
      entry,
    )
  }

  spareBySavedIds.set(
    savedIds,
    previousSavedIds,
  )
}
