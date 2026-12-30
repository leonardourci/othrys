import { PROVIDERS, type Harness } from '#agents/providers.ts'
import { sentComments } from '#chat/comment-message.ts'
import { mentionId, TASK_MENTION } from '#chat/mentions.ts'
import { foldKeepingLength, placeInText, textWords } from '#chat/text-matches.ts'
import type { OwnerAsk } from '#tasks/model.ts'
import { MARKS, type MarkedKind } from '#messages/about.ts'
import type { Link } from '#tasks/delivery/model.ts'
import { relevantUpdate, type TaskEvent, type TaskUpdate, type UpdateKind } from '#tasks/updates.ts'
import type { NameModel } from '#web-accounts/model-names.ts'
import { cutComment } from '#web-chat/chat.ts'
import type { AgentLaunch } from '#workers/model.ts'

export type ActivityKind = MarkedKind | 'message' | 'report' | 'status' | 'link'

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

const MARK_AT_LINE_OR_SENTENCE_START = new RegExp(
  String.raw`(?<=^|\n|[.!?)”"]\s)(?:[-*] )?(?:\*\*)?(${Object.values(MARKS).join('|')})(?:\*\*)?:(?:\*\*)?\s+`,
  'i',
)

const kindOfMark = ({ label }: { label: string }) => (Object.keys(MARKS) as MarkedKind[])
  .find(kind => MARKS[kind].toLowerCase() === label.toLowerCase())!

function splitMarks({ text }: { text: string }) {
  const [
    unmarked = '',
    ...labelsAndTexts
  ] = text.split(MARK_AT_LINE_OR_SENTENCE_START)
  const marked: {
    kind: MarkedKind
    text: string
  }[] = []

  for (let index = 0; index < labelsAndTexts.length; index += 2) {
    marked.push({
      kind: kindOfMark({ label: labelsAndTexts[index]! }),
      text: labelsAndTexts[index + 1]!.trim(),
    })
  }

  return {
    unmarked: unmarked.trim(),
    marked,
  }
}

const DONE = 'Done'
const OWN_CHIP = new RegExp(`^${TASK_MENTION.source}\\s*`)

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

function launchText({
  event,
  nameModel,
}: {
  event: TaskEvent
  nameModel: NameModel
}): string {
  const {
    harness,
    record,
  } = event.data as unknown as AgentLaunch
  const agent = [
    record?.account ?? PROVIDERS[harness as Harness]?.name,
    record?.model && nameModel({ model: record.model }),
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
  nameModel,
}: {
  cardId: string
  event: TaskEvent
  nameModel: NameModel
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
    entry.text = launchText({
      event,
      nameModel,
    })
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
    mark: MARKS[kind],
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
  oldestFirst,
  nameModel,
}: {
  cardId: string
  events: TaskEvent[]
  oldestFirst: boolean
  nameModel: NameModel
}): ActivityEntry[] {
  const direction = oldestFirst ? -1 : 1
  const entries = events.flatMap(event => entriesOf({
    cardId,
    event,
    nameModel,
  })).sort((
    a,
    b,
  ) => direction * (b.at.localeCompare(a.at) || b.seq - a.seq))

  return withOneDone({ entries })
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
  kinds,
}: {
  entries: ActivityEntry[]
  query: string
  kinds: string[]
}): ActivityEntry[] {
  const words = textWords({ query })
  const ofKind = kinds.length ? entries.filter(entry => kinds.includes(entry.kind)) : entries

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
