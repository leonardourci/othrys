import { readFileSync } from 'node:fs'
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
const TITLED_ITEM = /^- \*\*\S[^*]*\*\* \S/
const BULLET = /^[-*] /
const SHORT_DATE = 10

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

// One string per bullet with its continuation lines, or undefined when a line belongs to no bullet.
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
  pr,
}: {
  file: string
  text: string
  sections: Section[]
  today?: string
  pr?: number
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

  if (name && pr !== undefined && name.pr !== pr) {
    found.push(`the name carries #${name.pr}, not this pull request's #${pr}`)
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

// Puts every template section in order, writes Nothing. into empty ones and evens out spacing; content stays.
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
  const end = lines.findIndex(line => !line.trim())
  const last = end === -1 ? lines.length - 1 : end - 1
  lines[last] = `${lines[last]} (${note.date}, #${note.pr})`

  return lines.join('\n')
}

// Joins the notes into one version file: every section's items newest first, folded sections in <details>.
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
  const newest = notes.toSorted((first, second) => second.note.date.localeCompare(first.note.date)
    || second.note.pr - first.note.pr)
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

// A release with anything under New or Improved, or a new home format, is a minor one; otherwise a patch.
export function nextVersion({
  last,
  minor,
}: {
  last: string
  minor: boolean
}) {
  const [
    major,
    minorPart,
    patch,
  ] = last.replace(/^v/, '').split('.')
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
