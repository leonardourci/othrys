import { RELEASE_TAG } from '#cli/version.ts'
import { COMMON, guard, parse } from '#core/cli-support.ts'
import { TitanError } from '#store/errors.ts'
import { changelogGroups, type ChangelogGroup } from './groups.ts'
import { FOR_AGENTS, lastUpgradeKeys, runningChangelog } from './last-start.ts'
import type { ChangelogItem } from './notes.ts'
import { compareVersions } from './seen.ts'

function releaseVersion({ since }: { since: string }) {
  const tag = since.startsWith('v') ? since : `v${since}`

  if (!RELEASE_TAG.test(tag)) {
    throw new TitanError({
      message: `not a release version: ${since}`,
      code: 'VALIDATION_ERROR',
      help: ['Give a release version such as 0.4.0'],
    })
  }

  return tag.slice(1)
}

const sectionsOf = ({
  group,
  sections,
}: {
  group: ChangelogGroup
  sections: string[]
}) => Object.fromEntries(sections.flatMap(section => {
  const texts = group.items.filter(item => item.section === section).map(item => item.text)

  return texts.length ? [
    [
      section,
      texts,
    ],
  ] : []
}))

export const changelog = guard({
  handler: ({ args }) => {
    const { values } = parse({
      args,
      options: {
        ...COMMON,
        since: { type: 'string' },
        agents: { type: 'boolean' },
        'last-upgrade': { type: 'boolean' },
      },
      positionals: 0,
    })
    const running = runningChangelog()

    if (!running) {
      throw new TitanError({
        message: 'this build has no changelog.json',
        code: 'NOT_FOUND',
        help: ['Build Othrys with pnpm run build, then restart it'],
      })
    }

    const sinceFlag = values.since as string | undefined
    const since = sinceFlag === undefined ? undefined : releaseVersion({ since: sinceFlag })
    const upgraded = values['last-upgrade'] === true ? new Set(lastUpgradeKeys()) : undefined

    const kept = ({ item }: { item: ChangelogItem }) => {
      if (values.agents === true && item.section !== FOR_AGENTS) {
        return false
      }

      if (since && item.release && compareVersions({
        first: item.release,
        second: since,
      }) <= 0) {
        return false
      }

      return !upgraded || upgraded.has(item.key)
    }

    const groups = changelogGroups({
      items: running.items.filter(item => kept({ item })),
      releases: running.releases,
    })

    return {
      changes: groups.length ? Object.fromEntries(groups.map(group => [
        group.label,
        sectionsOf({
          group,
          sections: running.sections,
        }),
      ])) : 'none',
    }
  },
})
