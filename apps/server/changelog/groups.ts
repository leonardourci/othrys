import type { ChangelogItem, ChangelogRelease } from './notes.ts'

export interface ChangelogGroup {
  id: string
  label: string
  film?: ChangelogRelease['film']
  intro?: string
  items: ChangelogItem[]
}

const dayLabel = ({ date }: { date: string }) => new Date(`${date}T00:00:00Z`).toLocaleDateString(
  undefined,
  {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  },
)

export function changelogGroups({
  items,
  releases,
}: {
  items: ChangelogItem[]
  releases: ChangelogRelease[]
}): ChangelogGroup[] {
  const found: ChangelogGroup[] = []

  for (const item of items) {
    const id = item.release ?? item.date
    const group = found.find(candidate => candidate.id === id)

    if (group) {
      group.items.push(item)
      continue
    }

    const release = releases.find(candidate => candidate.version === item.release)
    found.push({
      id,
      label: release ? `Othrys ${release.version}: ${release.title}` : dayLabel({ date: item.date }),
      intro: release?.intro,
      film: release?.film,
      items: [item],
    })
  }

  return found
}
