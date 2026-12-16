import { githubApi } from '#integrations/github/pull-request.ts'
import { RELEASE_TAG } from '#cli/version.ts'

const RELEASES = '/repos/leonardourci/othrys/releases'
const LISTED = 30
const HEADING = /^(#{1,6})\s+(.*?)\s*$/
const DOWNLOADS = 'Downloads'
const FOR_AGENTS = 'For agents'

export interface Release {
  tag: string
  body: string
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
  const [
    a,
    b,
  ] = [
    numbers({ tag }),
    numbers({ tag: than }),
  ]
  const at = a.findIndex((
    part,
    index,
  ) => part !== b[index])

  return at !== -1 && a[at]! > (b[at] ?? 0)
}

// The lines of the section a heading opens, up to the next heading of the same or a higher level.
function section({
  body,
  title,
}: {
  body: string
  title: string
}): string | undefined {
  const lines = body.split('\n')
  const wanted = title.toLowerCase()
  const start = lines.findIndex(line => HEADING.exec(line)?.[2]?.toLowerCase() === wanted)

  if (start === -1) {
    return undefined
  }

  const level = HEADING.exec(lines[start]!)![1]!.length
  const rest = lines.slice(start + 1)
  const end = rest.findIndex(line => (HEADING.exec(line)?.[1]?.length ?? 7) <= level)
  const text = (end === -1 ? rest : rest.slice(
    0,
    end,
  )).join('\n').trim()

  return text || undefined
}

export const agentNotes = ({ body }: { body: string }) => section({
  body,
  title: FOR_AGENTS,
})

// What the owner reads: the notes without the download links.
const readable = ({ body }: { body: string }) => {
  const at = body.search(new RegExp(
    `^#{1,6}\\s+${DOWNLOADS}\\s*$`,
    'm',
  ))

  return (at === -1 ? body : body.slice(
    0,
    at,
  )).trim()
}

// The latest release, or every release newer than `since`, newest first.
export async function releasesSince({ since }: { since?: string }): Promise<Release[]> {
  if (since === undefined) {
    return [asRelease({ value: await githubApi({ args: [`${RELEASES}/latest`] }) })]
  }

  const listed = await githubApi({ args: [`${RELEASES}?per_page=${LISTED}`] }) as unknown[]

  return listed.map(value => asRelease({ value })).filter(release => RELEASE_TAG.test(release.tag)
    && newer({
      tag: release.tag,
      than: since.startsWith('v') ? since : `v${since}`,
    }))
}

// A canary has no release, so it has no notes.
export async function agentNotesOf({ version }: { version: string }): Promise<string | undefined> {
  if (!RELEASE_TAG.test(version)) {
    return undefined
  }

  return agentNotes({
    body: asRelease({ value: await githubApi({ args: [`${RELEASES}/tags/${version}`] }) }).body,
  })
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
}) => releases.map(release => {
  const text = agents ? agentNotes({ body: release.body }) : readable({ body: release.body })

  return text ? `${release.tag}\n${text}` : undefined
}).filter(Boolean)
  .join('\n\n')
