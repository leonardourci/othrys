import { githubApi, githubApiPages } from '#integrations/github/pull-request.ts'
import { RELEASE_TAG } from '#cli/version.ts'
import { TitanError } from '#store/errors.ts'

const RELEASES = '/repos/leonardourci/othrys/releases'
const HEADING = /^(#{1,6})\s+(.*?)\s*$/
const DOWNLOADS = 'downloads'
const FOR_AGENTS = 'for agents'
const FOLDED_FOR_AGENTS = /^<details><summary>for agents<\/summary>$/i
const FOLD_END = '</details>'

export interface Release {
  tag: string
  body: string
}

interface Heading {
  line: number
  level: number
  title: string
}

const asRelease = ({ value }: { value: unknown }): Release => {
  const {
    tag_name: tag,
    body,
  } = value as {
    tag_name: string
    body?: string | null
  }

  return {
    tag,
    body: body ?? '',
  }
}

const numbers = ({ tag }: { tag: string }) => tag.replace(
  /^v/,
  '',
).split('.')
  .map(Number)

const newer = ({
  tag,
  than,
}: {
  tag: string
  than: string
}) => {
  const version = numbers({ tag })
  const baseline = numbers({ tag: than })
  const differing = version.findIndex((
    part,
    index,
  ) => part !== baseline[index])

  return differing !== -1 && version[differing] > baseline[differing]
}

const headings = ({ lines }: { lines: string[] }): Heading[] => lines.flatMap((
  text,
  line,
) => {
  const match = HEADING.exec(text)

  return match ? [
    {
      line,
      level: match[1].length,
      title: match[2].toLowerCase(),
    },
  ] : []
})

function findSection({
  lines,
  title,
}: {
  lines: string[]
  title: string
}) {
  const all = headings({ lines })
  const opening = all.find(heading => heading.title === title)

  if (!opening) {
    return undefined
  }

  const closing = all.find(heading => heading.line > opening.line
    && heading.level <= opening.level)

  return {
    start: opening.line,
    end: closing?.line ?? lines.length,
  }
}

function findFoldedSection({ lines }: { lines: string[] }) {
  const start = lines.findIndex(line => FOLDED_FOR_AGENTS.test(line.trim()))

  if (start === -1) {
    return undefined
  }

  const end = lines.findIndex((
    line,
    index,
  ) => index > start && line.trim() === FOLD_END)

  return {
    start,
    end: end === -1 ? lines.length : end,
  }
}

const agentNotes = ({ body }: { body: string }) => {
  const lines = body.split('\n')
  const section = findSection({
    lines,
    title: FOR_AGENTS,
  }) ?? findFoldedSection({ lines })

  if (!section) {
    return undefined
  }

  const notes = lines.slice(
    section.start + 1,
    section.end,
  ).join('\n')
    .trim()

  return notes || undefined
}

const withoutDownloads = ({ body }: { body: string }) => {
  const lines = body.split('\n')
  const downloads = findSection({
    lines,
    title: DOWNLOADS,
  })

  if (!downloads) {
    return body.trim()
  }

  return lines.toSpliced(
    downloads.start,
    downloads.end - downloads.start,
  ).join('\n')
    .trim()
}

export async function latestRelease(): Promise<Release> {
  return asRelease({ value: await githubApi({ args: [`${RELEASES}/latest`] }) })
}

export async function releasesSince({ since }: { since: string }): Promise<Release[]> {
  const than = since.startsWith('v') ? since : `v${since}`

  if (!RELEASE_TAG.test(than)) {
    throw new TitanError({
      message: `not a release version: ${since}`,
      code: 'VALIDATION_ERROR',
      help: ['Give a release version such as 0.4.0'],
    })
  }

  const listed = await githubApiPages({ path: RELEASES })

  return listed.map(value => asRelease({ value })).filter(release => RELEASE_TAG.test(release.tag)
    && newer({
      tag: release.tag,
      than,
    }))
}

export async function agentNotesOf({ version }: { version: string }): Promise<string | undefined> {
  const releaseVersion = RELEASE_TAG.test(version)

  if (!releaseVersion) {
    return undefined
  }

  const release = asRelease({ value: await githubApi({ args: [`${RELEASES}/tags/${version}`] }) })

  return agentNotes({ body: release.body })
}

export const upgradedText = ({
  version,
  notes,
}: {
  version: string
  notes: string
}) => `Othrys upgraded to ${version}. For agents:\n${notes}`

export const changelogText = ({
  releases,
  agents,
}: {
  releases: Release[]
  agents: boolean
}) => releases.map(({
  tag,
  body,
}) => {
  const text = agents ? agentNotes({ body }) : withoutDownloads({ body })

  return text ? `${tag}\n${text}` : undefined
}).filter(Boolean)
  .join('\n\n')
