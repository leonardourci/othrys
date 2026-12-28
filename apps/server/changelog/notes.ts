import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { appendToFirstParagraph, MEDIA_LINE, PULL_REQUEST_URL } from './linked-text.ts'

interface Section {
  name: string
  fold: boolean
  titled: boolean
  max?: number
}

interface Note {
  date: string
  pr: number
  slug: string
}

interface Parsed {
  preamble: string[]
  sections: {
    name: string
    lines: string[]
  }[]
}

const NOTHING = 'Nothing.'
export const NOTES_FOLDER = 'changelog/next'
const CHANGELOG_FOLDER = 'changelog'
const TEMPLATE = 'changelog/template.md'
export const PLACEHOLDERS = [
  '{title}',
  '{text}',
]
const NOTE_NAME = /^(\d{4}-\d{2}-\d{2})-(\d+)-([a-z0-9]+(?:-[a-z0-9]+)*)\.md$/
const HEADING = /^## (.+?)\s*(?:<!--(.*)-->)?\s*$/
const TITLED_ITEM = /^- \*\*\S[^*]*\.\*\* \S/
const TITLE = /^- \*\*([^*]*)\*\* /
const MAX_MARK = /^max (\d+)$/
const BULLET = /^[-*] /
const SHORT_DATE = 10
const KEY_NUMBER_WIDTH = 8
const VERSION_FILE = /^(\d+\.\d+\.\d+)\.md$/
const FOLDED_HEADING = /^<details><summary>(.+)<\/summary>$/
const ITEM_DATE = /\s\((\d{4}-\d{2}-\d{2}), (?:#(\d+)|\[#(\d+)\]\([^)\s]+\))(?:, #\d+)*\)(?=\n|$)/
const PULL_REQUEST_MERGE = /^(\d+) Merge pull request #(\d+)(?:\s|$)/
const MILLISECONDS_PER_SECOND = 1000
export const MERGE_LOG = [
  'log',
  '--first-parent',
  '--merges',
  '--format=%ct %s',
]
const RELEASE_TITLE = /^# Othrys [^:]+:\s*(.*)$/
const POSTERS_FOLDER = 'changelog/posters'
const RELEASE_FILM_LINE = /^\[!\[[^\]]*\]\([^\s)]+\)\]\((https:\/\/(?:youtu\.be\/|(?:www\.)?youtube\.com\/watch\?v=)([\w-]{11}))\)\s*$/m

export const dayUtc = ({ date }: { date: Date }) => date.toISOString().slice(
  0,
  SHORT_DATE,
)

export const todayUtc = () => dayUtc({ date: new Date() })

export function mergeDays({ log }: { log: string }): Map<number, string> {
  const oldestFirst = log.split('\n').toReversed()

  return new Map(oldestFirst
    .flatMap(line => {
      const merge = PULL_REQUEST_MERGE.exec(line)

      return merge ? [
        [
          Number(merge[2]),
          dayUtc({ date: new Date(Number(merge[1]) * MILLISECONDS_PER_SECOND) }),
        ] as const,
      ] : []
    }))
}

const sectionsOf = ({ text }: { text: string }): Section[] => text.split('\n')
  .flatMap(line => {
    const heading = HEADING.exec(line)

    if (!heading) {
      return []
    }

    const marks = (heading[2] ?? '').split(',').map(mark => mark.trim())
    const max = marks.map(mark => MAX_MARK.exec(mark)?.[1]).find(Boolean)

    return [
      {
        name: heading[1],
        fold: marks.includes('fold'),
        titled: marks.includes('titled'),
        max: max === undefined ? undefined : Number(max),
      },
    ]
  })

export const readSections = ({ root }: { root: string }) => sectionsOf({
  text: readFileSync(
    join(
      root,
      TEMPLATE,
    ),
    'utf8',
  ),
})

export function noteName({ file }: { file: string }): Note | undefined {
  const parts = NOTE_NAME.exec(file)

  return parts ? {
    date: parts[1],
    pr: Number(parts[2]),
    slug: parts[3],
  } : undefined
}

export const noteFile = ({
  date,
  pr,
  slug,
}: Note) => `${date}-${pr}-${slug}.md`

const realDate = ({ date }: { date: string }) => {
  const parsed = new Date(`${date}T00:00:00Z`)

  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().startsWith(date)
}

function parse({ text }: { text: string }): Parsed {
  const parsed: Parsed = {
    preamble: [],
    sections: [],
  }

  for (const line of text.replaceAll(
    '\r\n',
    '\n',
  ).split('\n')) {
    const heading = /^## (.+?)\s*$/.exec(line)

    if (heading) {
      parsed.sections.push({
        name: heading[1],
        lines: [],
      })
    } else if (parsed.sections.length) {
      parsed.sections[parsed.sections.length - 1].lines.push(line)
    } else {
      parsed.preamble.push(line)
    }
  }

  return parsed
}

function items({ lines }: { lines: string[] }): string[] | undefined {
  const found: string[][] = []
  let blankRun: string[] = []

  for (const line of lines.map(text => text.trimEnd())) {
    if (!line) {
      blankRun.push(line)
    } else if (BULLET.test(line)) {
      found.push([`- ${line.slice(2)}`])
      blankRun = []
    } else if (found.length && /^\s{2,}\S/.test(line)) {
      found[found.length - 1].push(
        ...blankRun,
        line,
      )
      blankRun = []
    } else {
      return undefined
    }
  }

  return found.map(item => item.join('\n'))
}

const sectionBody = ({ lines }: { lines: string[] }) => lines.map(line => line.trim())
  .filter(Boolean)

export function problems({
  file,
  text,
  sections,
  today = todayUtc(),
}: {
  file: string
  text: string
  sections: Section[]
  today?: string
}): string[] {
  const found: string[] = []
  const name = noteName({ file })

  if (!name) {
    found.push('the name must be <YYYY-MM-DD>-<pull request number>-<lowercase-words>.md')
  } else if (!realDate({ date: name.date })) {
    found.push(`${name.date} is not a date`)
  } else if (name.date > today) {
    found.push(`${name.date} is after today (${today}, UTC)`)
  }

  const parsed = parse({ text })

  if (sectionBody({ lines: parsed.preamble }).length) {
    found.push('text before the first section')
  }

  const expected = sections.map(section => section.name)
  const actual = parsed.sections.map(section => section.name)

  if (expected.join('\n') !== actual.join('\n')) {
    found.push(`the sections must be, in this order: ${expected.join(', ')}`)
  }

  for (const section of parsed.sections) {
    const rule = sections.find(known => known.name === section.name)
    const body = sectionBody({ lines: section.lines })

    if (!rule || body.join('\n') === NOTHING) {
      continue
    }

    const bullets = items({ lines: section.lines })

    if (!body.length) {
      found.push(`${section.name} is empty; write ${NOTHING}`)
    } else if (!bullets?.length) {
      found.push(`${section.name} must be ${NOTHING} or a list of items`)
    } else if (rule.titled && bullets.some(item => !TITLED_ITEM.test(item))) {
      found.push(`each item in ${section.name} starts with a bold title: - **Title.** What changed.`)
    } else if (rule.max !== undefined) {
      found.push(...tooLong({
        bullets,
        rule,
        max: rule.max,
      }))
    }
  }

  return found
}

function itemLength({
  item,
  titled,
}: {
  item: string
  titled: boolean
}) {
  const text = item.split('\n')
    .filter(line => line.trim() && !MEDIA_LINE.test(line))
    .map(line => line.trim())
    .join(' ')

  return (titled ? text.replace(
    TITLE,
    '',
  ) : text.slice(2)).length
}

function tooLong({
  bullets,
  rule,
  max,
}: {
  bullets: string[]
  rule: Section
  max: number
}) {
  return bullets.flatMap(item => {
    const length = itemLength({
      item,
      titled: rule.titled,
    })

    if (length <= max) {
      return []
    }

    const name = (rule.titled ? TITLE.exec(item)?.[1] : undefined) ?? `${item.slice(
      2,
      42,
    )}…`
    const counted = rule.titled ? ' after its title' : ''

    return [`${rule.name}: "${name}" has ${length} characters${counted}; keep it to ${max}, one short sentence, and leave the rest in the pull request`]
  })
}

export function format({
  text,
  sections,
}: {
  text: string
  sections: Section[]
}): string {
  const parsed = parse({ text })
  const known = new Set(sections.map(section => section.name))
  const blocks = [
    ...sections.map(section => ({
      name: section.name,
      lines: parsed.sections.filter(found => found.name === section.name)
        .flatMap(found => found.lines),
    })),
    ...parsed.sections.filter(found => !known.has(found.name)),
  ].map(section => {
    const bullets = items({ lines: section.lines })
    const body = sectionBody({ lines: section.lines })
    const content = !body.length ? NOTHING
      : bullets?.length ? bullets.join('\n')
        : section.lines.map(line => line.trimEnd()).join('\n')
          .trim()

    return `## ${section.name}\n\n${content}`
  })
  const preamble = parsed.preamble.map(line => line.trimEnd()).join('\n')
    .trim()

  return `${[
    preamble,
    ...blocks,
  ].filter(Boolean).join('\n\n')}\n`
}

export function emptyNote({ sections }: { sections: Section[] }) {
  return format({
    text: '',
    sections,
  })
}

const dated = ({
  item,
  note,
}: {
  item: string
  note: Note
}) => appendToFirstParagraph({
  item,
  suffix: ` (${note.date}, [#${note.pr}](${PULL_REQUEST_URL}${note.pr}))`,
})

export function releaseText({
  version,
  heading,
  notes,
  sections,
}: {
  version: string
  heading: string
  notes: {
    note: Note
    text: string
  }[]
  sections: Section[]
}): string {
  const newest = notes.toSorted((
    first,
    second,
  ) => second.note.date.localeCompare(first.note.date) || second.note.pr - first.note.pr)
  const blocks = sections.flatMap(section => {
    const entries = newest.flatMap(({
      note,
      text,
    }) => {
      const found = parse({ text }).sections.find(candidate => candidate.name === section.name)
      const body = found ? sectionBody({ lines: found.lines }) : []

      if (!found || body.join('\n') === NOTHING) {
        return []
      }

      return (items({ lines: found.lines }) ?? []).map(item => dated({
        item,
        note,
      }))
    })

    if (!entries.length) {
      return []
    }

    const list = entries.join('\n')

    return [section.fold ? `<details><summary>${section.name}</summary>\n\n${list}\n\n</details>` : `## ${section.name}\n\n${list}`]
  })

  return `${[
    heading.replaceAll(
      '{version}',
      version,
    ).trim(),
    ...blocks,
  ].join('\n\n')}\n`
}

export function nextVersion({
  last,
  minor,
}: {
  last: string
  minor: boolean
}) {
  if (!/^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(last)) {
    return undefined
  }

  const [
    major,
    minorPart,
    patch,
  ] = last.replace(
    /^v/,
    '',
  ).split('.')
    .map(Number)

  return minor ? `${major}.${minorPart + 1}.0` : `${major}.${minorPart}.${patch + 1}`
}

export function hasChanges({
  text,
  section,
}: {
  text: string
  section: string
}) {
  const found = parse({ text }).sections.find(candidate => candidate.name === section)

  return !!found && sectionBody({ lines: found.lines }).join('\n') !== NOTHING
    && sectionBody({ lines: found.lines }).length > 0
}

export interface ChangelogItem {
  key: string
  date: string
  pr: number
  section: string
  fold: boolean
  text: string
  release?: string
}

export interface ChangelogRelease {
  version: string
  title: string
  intro: string
  film?: {
    youtube: string
    poster: string
  }
}

const itemKey = ({
  date,
  pr,
}: {
  date: string
  pr: number
}) => `${date}-${String(pr).padStart(
  KEY_NUMBER_WIDTH,
  '0',
)}`

function noteItems({
  text,
  note,
  sections,
}: {
  text: string
  note: Note
  sections: Section[]
}): ChangelogItem[] {
  return parse({ text }).sections.flatMap(found => {
    const rule = sections.find(section => section.name === found.name)

    if (!rule || sectionBody({ lines: found.lines }).join('\n') === NOTHING) {
      return []
    }

    return (items({ lines: found.lines }) ?? []).map(item => ({
      key: itemKey(note),
      date: note.date,
      pr: note.pr,
      section: rule.name,
      fold: rule.fold,
      text: item.slice(2),
    }))
  })
}

function releaseItems({
  files,
  version,
  text,
  sections,
}: {
  files: Record<string, string>
  version: string
  text: string
  sections: Section[]
}) {
  const plain = text.split('\n').flatMap(line => {
    const folded = FOLDED_HEADING.exec(line.trim())

    if (folded) {
      return [`## ${folded[1]}`]
    }

    return line.trim() === '</details>' ? [] : [line]
  })
    .join('\n')
  const parsed = parse({ text: plain })
  const [
    heading = '',
    ...intro
  ] = parsed.preamble.filter(line => line.trim())
  const found = parsed.sections.flatMap(section => {
    const rule = sections.find(known => known.name === section.name)

    return rule ? (items({ lines: section.lines }) ?? []).flatMap(item => {
      const dated = ITEM_DATE.exec(item)

      if (!dated) {
        return []
      }

      const pr = Number(dated[2] ?? dated[3])

      return [
        {
          key: itemKey({
            date: dated[1],
            pr,
          }),
          date: dated[1],
          pr,
          section: rule.name,
          fold: rule.fold,
          text: item.replace(
            ITEM_DATE,
            '',
          ).slice(2),
          release: version,
        },
      ]
    }) : []
  })

  const introduction = intro.join('\n')
  const poster = RELEASE_FILM_LINE.exec(introduction)
  const picture = poster ? files[`${POSTERS_FOLDER}/${poster[2]}.svg`] : undefined
  const release: ChangelogRelease = {
    version,
    title: RELEASE_TITLE.exec(heading)?.[1] ?? '',
    intro: poster && picture ? introduction.replace(
      poster[0],
      '',
    ).trim() : introduction,
    ...(poster && picture ? {
      film: {
        youtube: poster[2],
        poster: `data:image/svg+xml;base64,${Buffer.from(picture).toString('base64')}`,
      },
    } : {}),
  }

  return {
    release,
    items: found,
  }
}

export interface Changelog {
  items: ChangelogItem[]
  releases: ChangelogRelease[]
  sections: string[]
}

export function changelogOf({
  files,
  merged,
}: {
  files: Record<string, string>
  merged: Map<number, string>
}): Changelog {
  const template = files[TEMPLATE]

  if (template === undefined) {
    return {
      items: [],
      releases: [],
      sections: [],
    }
  }

  const sections = sectionsOf({ text: template })
  const entries = Object.entries(files)
  const notes = entries.flatMap(([
    path,
    text,
  ]) => {
    const note = dirname(path) === NOTES_FOLDER ? noteName({ file: basename(path) }) : undefined

    return note ? noteItems({
      text,
      note: {
        ...note,
        date: merged.get(note.pr) ?? note.date,
      },
      sections,
    }) : []
  })
  const released = entries.flatMap(([
    path,
    text,
  ]) => {
    const version = dirname(path) === CHANGELOG_FOLDER
      ? VERSION_FILE.exec(basename(path))?.[1]
      : undefined

    return version ? [
      releaseItems({
        files,
        version,
        text,
        sections,
      }),
    ] : []
  })

  return {
    items: [
      ...notes,
      ...released.flatMap(release => release.items),
    ].toSorted((
      first,
      second,
    ) => second.key.localeCompare(first.key)),
    releases: released.map(release => release.release),
    sections: sections.map(section => section.name),
  }
}

function mergeLogOrEmptyWithoutGit({ root }: { root: string }): string {
  try {
    return execFileSync(
      'git',
      MERGE_LOG,
      {
        cwd: root,
        encoding: 'utf8',
        maxBuffer: Infinity,
        stdio: [
          'ignore',
          'pipe',
          'ignore',
        ],
      },
    )
  } catch {
    return ''
  }
}

export function changelogData({ root }: { root: string }): Changelog {
  const files = [
    CHANGELOG_FOLDER,
    NOTES_FOLDER,
    POSTERS_FOLDER,
  ].flatMap(folder => {
    const path = join(
      root,
      folder,
    )

    return existsSync(path) ? readdirSync(path).filter(file => file.endsWith('.md') || file.endsWith('.svg'))
      .map(file => [
        `${folder}/${file}`,
        readFileSync(
          join(
            path,
            file,
          ),
          'utf8',
        ),
      ]) : []
  })

  return changelogOf({
    files: Object.fromEntries(files),
    merged: mergeDays({ log: mergeLogOrEmptyWithoutGit({ root }) }),
  })
}
