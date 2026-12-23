import type { Changelog, ChangelogItem } from './notes.ts'

// Notes land out of order, so a change is new until its key or its release was shown, not by where it sorts.
export interface SeenChanges {
  // The newest release shown, or empty.
  release: string
  // Keys of shown changes whose release has not been shown yet.
  notes: string[]
  // The commit an upgrade would install, as last shown; it brings the dot back when its changes cannot be read.
  upgrade: string
}

export const NOTHING_SEEN: SeenChanges = {
  release: '',
  notes: [],
  upgrade: '',
}

const versionParts = ({ version }: { version: string }) => version.split('.').map(Number)

// Compares X.Y.Z versions; an empty version is older than any.
export function compareVersions({
  first,
  second,
}: {
  first: string
  second: string
}): number {
  if (!first || !second) {
    return Number(Boolean(first)) - Number(Boolean(second))
  }

  const left = versionParts({ version: first })
  const right = versionParts({ version: second })

  for (const [
    index,
    part,
  ] of left.entries()) {
    const difference = part - (right[index] ?? 0)

    if (difference) {
      return difference
    }
  }

  return 0
}

export const isNew = ({
  item,
  seen,
}: {
  item: ChangelogItem
  seen: SeenChanges
}) => !seen.notes.includes(item.key) && !(item.release && compareVersions({
  first: item.release,
  second: seen.release,
}) <= 0)

// The seen mark after the window showed the installed changelog and, when an upgrade is out, what it would bring.
export function seenAfter({
  seen,
  installed,
  coming,
  target,
}: {
  seen: SeenChanges
  installed: Changelog
  coming?: Changelog
  target?: string
}): SeenChanges {
  const release = installed.releases.reduce(
    (
      newest,
      { version },
    ) => compareVersions({
      first: version,
      second: newest,
    }) > 0 ? version : newest,
    seen.release,
  )
  const covered = new Set(installed.items.filter(item => item.release && compareVersions({
    first: item.release,
    second: release,
  }) <= 0).map(item => item.key))
  const notes = [
    ...new Set([
      ...seen.notes,
      ...installed.items.map(item => item.key),
      ...coming?.items.map(item => item.key) ?? [],
    ]),
  ].filter(key => !covered.has(key))
    .toSorted()

  return {
    release,
    notes,
    upgrade: target ?? seen.upgrade,
  }
}

export const sameSeen = ({
  first,
  second,
}: {
  first: SeenChanges
  second: SeenChanges
}) => first.release === second.release && first.upgrade === second.upgrade
  && first.notes.join() === second.notes.join()
