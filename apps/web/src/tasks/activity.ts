import { PROVIDERS, type Harness } from '#agents/providers.ts'
import { sentComments } from '#chat/comment-message.ts'
import { mentionId, TASK_MENTION } from '#chat/mentions.ts'
import { foldKeepingLength, placeInText, textWords } from '#chat/text-matches.ts'
import type { OwnerAsk } from '#tasks/model.ts'
import type { Link } from '#tasks/delivery/model.ts'
import { relevantUpdate, type TaskEvent, type TaskUpdate, type UpdateKind } from '#tasks/updates.ts'
import { shortModel } from '#web-accounts/model-chip.tsx'
import { cutComment } from '#web-chat/chat.ts'
import type { AgentLaunch } from '#workers/model.ts'

export type ActivityKind = 'decision' | 'learning' | 'remaining' | 'message' | 'report' | 'status' | 'link'

interface ActivityComment {
  words: string
  about: string
}

export interface ActivityEntry {
  id: string
  at: string
  seq: number
  kind: ActivityKind
  icon?: string
  title: string
  mark?: string
  text: string
  comments: ActivityComment[]
  link?: Link
}

const KINDS: Record<UpdateKind, ActivityKind> = {
  ask: 'message',
  titan: 'message',
  told: 'message',
  report: 'report',
  link: 'link',
  status: 'status',
  worker: 'status',
  created: 'status',
  renamed: 'status',
  done: 'status',
  plain: 'status',
}

const EVENT_ICONS: Partial<Record<UpdateKind, string>> = {
  created: 'plus',
  done: 'check',
}

const TITLES: Record<string, string> = {
  'Told the worker': 'Titan told the worker',
  'Link attached': 'Link added',
}

const MARKS: Record<string, {
  label: string
  kind: ActivityKind
}> = {
  'decision': {
    label: 'Decision',
    kind: 'decision',
  },
  'learned': {
    label: 'Learned',
    kind: 'learning',
  },
  'left to do': {
    label: 'Left to do',
    kind: 'remaining',
  },
}
// A mark opens a line or a sentence, also as a list item or in bold.
const MARK = new RegExp(
  String.raw`(?<=^|\n|[.!?)”"]\s)(?:[-*] )?(?:\*\*)?(${Object.keys(MARKS).join('|')})(?:\*\*)?:(?:\*\*)?\s+`,
  'i',
)
const PARAGRAPHS = /\n{2,}/

function splitMarks({ text }: { text: string }) {
  const unmarked: string[] = []
  const marked: {
    label: string
    kind: ActivityKind
    text: string
  }[] = []

  for (const paragraph of text.split(PARAGRAPHS)) {
    const [
      before = '',
      ...marks
    ] = paragraph.split(MARK)

    if (before.trim()) {
      unmarked.push(before.trim())
    }

    for (let index = 0; index < marks.length; index += 2) {
      marked.push({
        ...MARKS[marks[index]!.toLowerCase()]!,
        text: marks[index + 1]!.trim(),
      })
    }
  }

  return {
    unmarked: marked.length ? unmarked.join('\n\n') : text,
    marked,
  }
}

const DONE = 'Done'
const OWN_CHIP = new RegExp(`^${TASK_MENTION.source}\\s*`)

// The card already names its task, so its own chip would only repeat the title.
const withoutOwnChip = ({
  text,
  cardId,
}: {
  text: string
  cardId: string
}) => {
  const lead = OWN_CHIP.exec(text)

  return lead && mentionId({ href: lead[2]! }) === cardId ? text.slice(lead[0].length) : text
}

const paragraphs = ({ texts }: { texts: (string | undefined)[] }) => texts.filter(Boolean).join('\n\n')

const modelName = ({ model }: { model: string }) => shortModel({ model }).replace(
  /^[a-z]+$/,
  name => name.charAt(0).toUpperCase() + name.slice(1),
)

function launchText({ event }: { event: TaskEvent }): string {
  const {
    harness,
    record,
  } = event.data as unknown as AgentLaunch
  const agent = [
    record?.account ?? PROVIDERS[harness as Harness]?.name,
    record?.model && modelName({ model: record.model }),
    record?.effort && `${record.effort} effort`,
  ].filter(Boolean).join(' · ')

  return paragraphs({
    texts: [
      agent,
      event.reason,
      event.details,
    ],
  })
}

function createdText({
  event,
  note,
}: {
  event: TaskEvent
  note: string
}): string {
  const {
    title,
    ask,
  } = event.data as {
    title: string
    ask?: OwnerAsk
  }

  return paragraphs({
    texts: [
      title,
      note,
      ask && `Initial request: “${ask.text}”`,
    ],
  })
}

function ownerMessage({ text }: { text: string }): Pick<ActivityEntry, 'text' | 'comments'> {
  const sent = sentComments({ text })

  if (!sent) {
    return {
      text,
      comments: [],
    }
  }

  return {
    text: sent.message,
    comments: sent.comments.map(({
      words,
      quote,
      drawing,
    }) => ({
      words,
      about: [
        quote && `About “${cutComment({ text: quote })}”`,
        drawing && `${drawing.title}, version ${drawing.version}`,
      ].filter(Boolean).join(' · '),
    })),
  }
}

const holdsMarks = ({
  event,
  row,
}: {
  event: TaskEvent
  row: Pick<TaskUpdate, 'kind'>
}) => event.type === 'task.worker-line' && event.data?.code !== 'invalid'
  || event.type === 'card.replied' && row.kind === 'told'
  || event.type === 'titan.message' && row.kind === 'titan'

const saysNothingWithoutText = ({
  event,
  kind,
}: {
  event: TaskEvent
  kind: ActivityKind
}) => kind !== 'status' || event.data?.code === 'note'

function entriesOf({
  cardId,
  event,
}: {
  cardId: string
  event: TaskEvent
}): ActivityEntry[] {
  const row = relevantUpdate({ event })

  if (!row) {
    return []
  }

  const entry: ActivityEntry = {
    id: event.id,
    at: row.at ?? event.at,
    seq: event.seq,
    kind: KINDS[row.kind],
    icon: EVENT_ICONS[row.kind],
    title: TITLES[row.state] ?? row.state,
    text: row.note,
    comments: [],
    link: row.link,
  }

  if (row.kind === 'worker') {
    entry.text = launchText({ event })
  } else if (row.kind === 'created') {
    entry.text = createdText({
      event,
      note: row.note,
    })
  } else if (row.kind === 'ask') {
    Object.assign(
      entry,
      ownerMessage({
        text: withoutOwnChip({
          text: row.note,
          cardId,
        }),
      }),
    )
  }

  if (!holdsMarks({
    event,
    row,
  })) {
    return [entry]
  }

  const {
    unmarked,
    marked,
  } = splitMarks({ text: entry.text })
  const marks = marked.map((
    {
      label,
      kind,
      text,
    },
    index,
  ): ActivityEntry => ({
    id: `${entry.id}#${index}`,
    at: entry.at,
    seq: entry.seq,
    kind,
    title: entry.kind === 'status' ? 'Worker note' : entry.title,
    mark: label,
    text,
    comments: [],
  }))

  if (marks.length && !unmarked && saysNothingWithoutText({
    event,
    kind: entry.kind,
  })) {
    return marks
  }

  return [
    {
      ...entry,
      text: unmarked,
    },
    ...marks,
  ]
}

// Closing a task can record two outcomes at the same moment: one Done row.
function withOneDone({ entries }: { entries: ActivityEntry[] }): ActivityEntry[] {
  const doneAt = new Map<string, ActivityEntry>()

  return entries.filter(entry => {
    if (entry.title !== DONE) {
      return true
    }

    const kept = doneAt.get(entry.at)

    if (!kept) {
      doneAt.set(
        entry.at,
        entry,
      )

      return true
    }

    kept.text ||= entry.text

    return false
  })
}

export function activityEntries({
  cardId,
  events,
}: {
  cardId: string
  events: TaskEvent[]
}): ActivityEntry[] {
  const newestFirst = events.flatMap(event => entriesOf({
    cardId,
    event,
  })).sort((
    a,
    b,
  ) => b.at.localeCompare(a.at) || b.seq - a.seq)

  return withOneDone({ entries: newestFirst })
}

const shownWords = ({
  entry: {
    title,
    mark,
    text,
    comments,
    link,
  },
}: {
  entry: ActivityEntry
}) => [
  title,
  mark,
  text,
  ...comments.flatMap(({
    words,
    about,
  }) => [
    words,
    about,
  ]),
  link?.number && `#${link.number}`,
  link?.title,
  link?.url,
].filter(Boolean).join(' ')

export function matchingEntries({
  entries,
  query,
  kind,
}: {
  entries: ActivityEntry[]
  query: string
  kind?: ActivityKind
}): ActivityEntry[] {
  const words = textWords({ query })
  const ofKind = kind ? entries.filter(entry => entry.kind === kind) : entries

  if (!words.length) {
    return ofKind
  }

  return ofKind.filter(entry => {
    const folded = foldKeepingLength({ text: shownWords({ entry }).normalize('NFC') })

    return words.every(word => placeInText({
      folded,
      word,
    }))
  })
}
