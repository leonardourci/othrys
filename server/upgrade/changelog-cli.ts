import { COMMON, guard, parse } from '#core/cli-support.ts'
import { changelogText, latestRelease, releasesSince } from './release-notes.ts'

export const changelog = guard({
  handler: async ({ args }) => {
    const { values } = parse({
      args,
      options: {
        ...COMMON,
        since: { type: 'string' },
        agents: { type: 'boolean' },
      },
      positionals: 0,
    })
    const agents = values.agents === true
    const since = values.since as string | undefined
    const releases = since === undefined ? [await latestRelease()] : await releasesSince({ since })
    const notes = changelogText({
      releases,
      agents,
    })

    return {
      releases: releases.map(release => release.tag),
      notes: notes || (agents ? 'none: no For agents section in these releases' : 'none: no release notes'),
      help: [
        'Run `othrys changelog --since <version>` for every release after that version',
        'Run `othrys changelog --agents` for only the For agents sections',
      ],
    }
  },
})
