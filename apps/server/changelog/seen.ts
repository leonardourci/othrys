import type { Changelog, ChangelogItem } from './notes.ts'

export interface SeenChanges {
  release: string
  notes: string[]
  upgrade: string
}

export const NOTHING_SEEN: SeenChanges = {
  release: '',
  notes: [],
  upgrade: '',
}

const versionParts = ({ version }: { version: string }) => version.split('.').map(Number)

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
