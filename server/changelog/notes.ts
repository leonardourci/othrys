import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

interface Section {
  name: string
  fold: boolean
  titled: boolean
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
export const PLACEHOLDERS = [
  '{title}',
  '{text}',
]
const NOTE_NAME = /^(\d{4}-\d{2}-\d{2})-(\d+)-([a-z0-9]+(?:-[a-z0-9]+)*)\.md$/
const HEADING = /^## (.+?)\s*(?:<!--(.*)-->)?\s*$/
const TITLED_ITEM = /^- \*\*\S[^*]*\.\*\* \S/
const BULLET = /^[-*] /
const SHORT_DATE = 10
const KEY_NUMBER_WIDTH = 8
const VERSION_FILE = /^(\d+\.\d+\.\d+)\.md$/
const FOLDED_HEADING = /^<details><summary>(.+)<\/summary>$/
const ITEM_DATE = /\s\((\d{4}-\d{2}-\d{2}), #(\d+)\)(?=\n|$)/
const RELEASE_TITLE = /^# Othrys [^:]+:\s*(.*)$/

export const todayUtc = () => new Date().toISOString()
  .slice(
    0,
    SHORT_DATE,
  )

export function readSections({ root }: { root: string }): Section[] {
  return readFileSync(
    join(
      root,
      'changelog/template.md',
    ),
    'utf8',
  ).split('\n')
    .flatMap(line => {
      const heading = HEADING.exec(line)

      if (!heading) {
        return []
      }

      const marks = (heading[2] ?? '').split(',').map(mark => mark.trim())

      return [
        {
          name: heading[1],
          fold: marks.includes('fold'),
          titled: marks.includes('titled'),
        },
      ]
    })
}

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
      parsed.sections.at(-1)!.lines.push(line)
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
      found.at(-1)!.push(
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
    }
  }

  return found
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
}) => {
  const lines = item.split('\n')
  const end = lines.findIndex(line => !line.trim() || /^\s+!\[/.test(line))
  const last = end === -1 ? lines.length - 1 : end - 1
  lines[last] = `${lines[last]} (${note.date}, #${note.pr})`

  return lines.join('\n')
}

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
}

// Sorts by date, then pull request number, as plain text.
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
  version,
  text,
  sections,
}: {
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

      const pr = Number(dated[2])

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

  const release: ChangelogRelease = {
    version,
    title: RELEASE_TITLE.exec(heading)?.[1] ?? '',
    intro: intro.join('\n'),
  }

  return {
    release,
    items: found,
  }
}

// Everything the What's new window shows, newest first: the unreleased notes and every release file.
export function changelogData({ root }: { root: string }) {
  const sections = readSections({ root })
  const folder = join(
    root,
    NOTES_FOLDER,
  )
  const notes = existsSync(folder) ? readdirSync(folder).flatMap(file => {
    const note = noteName({ file })

    return note ? noteItems({
      text: readFileSync(
        join(
          folder,
          file,
        ),
        'utf8',
      ),
      note,
      sections,
    }) : []
  }) : []
  const released = readdirSync(join(
    root,
    'changelog',
  )).flatMap(file => {
    const version = VERSION_FILE.exec(file)?.[1]

    return version ? [
      releaseItems({
        version,
        text: readFileSync(
          join(
            root,
            'changelog',
            file,
          ),
          'utf8',
        ),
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
