import type { TitanEvent, TitanState } from '#store/model.ts'
import { reportActor } from './actors.ts'
import { UPGRADE_NOTES_ID_PREFIX } from '#upgrade/model.ts'
import { activeHelperBatches, needsMain } from '#routine-helper/state.ts'
import { TITAN_CARD } from './identity.ts'
import { taskMention } from '#chat/mentions.ts'
import { cardNews } from './card-feed.ts'
import { isNotice, pendingNotices } from './notices.ts'
import type { WakeReason } from './wake-reasons.ts'
import { heardAndPassed, isHeardNews, normalizeWakeItems, reportText, settledCheckItem, upsertWakeItem, wakeItemDue } from './wake-items.ts'

const CONTEXT_NOTE_LIMIT = 20
const RECORDED_LIMIT = 100
const CONTEXT_TURN_LINES = 8
const CONTEXT_NOTE_CHARS = 400
const REPORT_CHARS = 2000
const OUTCOME_CHARS = 600
const ROUTINE_TURN_CHARS = 2000
const UPDATES_TURN_CHARS = 3000
const RECORDED_TURN_CHARS = 3000
const BRIEF_UPDATE_CHARS = 120
const WORKER_REPORT_KINDS: WakeReason['kind'][] = [
  'report',
  'declared',
  'reply',
]

export interface ContextNote {
  topic?: string
  source?: string
  episode?: string
  wake?: WakeReason
  checkOnce?: boolean
  deliveries?: number
  helperAttempted?: boolean
  quotaAccount?: string
  id: string
  seq: number
  text: string
  task?: string
  report?: boolean
  handled?: boolean
  from?: string
  helper?: boolean
  routine?: boolean
  mainOnly?: boolean
  presented?: boolean
  shown?: boolean
  newerLine?: string
  heardOnce?: boolean
  recorded?: boolean
}

export const isUpdate = ({ note }: { note: ContextNote }) => note.report === true && !note.handled

function line({
  text,
  limit = CONTEXT_NOTE_CHARS,
}: {
  text: string
  limit?: number
}): string {
  const clean = text.replace(
    /\s+/g,
    ' ',
  ).trim()

  return clean.length > limit ? `${clean.slice(
    0,
    limit - 1,
  )}…` : clean
}

export function applyContextNotes({
  state,
  event,
}: {
  state: TitanState
  event: TitanEvent
}): void {
  if (event.type === 'titan.wakes-migrated') {
    normalizeWakeItems({ state })
    state.wakeItemsVersion = 1

    return
  }

  if (event.type === 'titan.presented') {
    for (const note of state.contextNotes ?? []) {
      if (event.data.ids.includes(note.id)) {
        note.presented = true
      }
    }

    return
  }

  if (event.type === 'titan.processed') {
    state.processedUpdates ??= {}

    for (const note of state.contextNotes ?? []) {
      if (note.episode && event.data.ids.includes(note.id)) {
        state.processedUpdates[`episode:${note.episode}`] = true
      }
    }

    for (const id of event.data.ids) {
      state.processedUpdates[`record:${id}`] = true
    }

    state.contextNotes = state.contextNotes?.filter(note => !event.data.ids.includes(note.id))

    return
  }

  if (event.type === 'titan.context-delivered') {
    const delivered = new Set(event.data.ids)

    state.contextNotes = (state.contextNotes ?? []).filter(note => {
      if (!delivered.has(note.id)) {
        return true
      }

      if (!note.report) {
        return note.recorded === true && event.data.failed === true
      }

      if (note.presented) {
        if (!event.data.failed) {
          note.shown = true
        }

        note.deliveries = Math.max(
          note.deliveries ?? 0,
          Math.min(
            event.data.failed ? 1 : 2,
            (note.deliveries ?? 0) + 1,
          ),
        )
      }

      return !heardAndPassed({ note })
    })
    state.titanHandledSeq = Math.max(
      state.titanHandledSeq ?? 0,
      event.data.through,
    )

    return
  }

  if (event.type === 'titan.helper-acknowledged' && event.data.through !== undefined) {
    const through = event.data.through
    state.contextNotes = state.contextNotes?.filter(note => note.report || !note.helper
      || note.seq > through)
  }

  const add = ({
    id = event.id,
    text,
    task = event.type === 'titan.message' ? event.data.task : event.cardId,
    report = false,
    verbatim = false,
    helper = false,
    routine: routineWork = false,
    mainOnly = false,
    heardOnce = false,
    recorded = false,
    topic,
    seq = event.seq,
  }: {
    id?: string
    text: string
    task?: string
    report?: boolean
    verbatim?: boolean
    helper?: boolean
    routine?: boolean
    mainOnly?: boolean
    heardOnce?: boolean
    recorded?: boolean
    topic?: string
    seq?: number
  }) => {
    const notes = state.contextNotes ?? []

    if (notes.some(note => note.id === id)) {
      return
    }

    if (recorded) {
      const beyondLimit = notes.filter(note => note.recorded).slice(
        0,
        1 - RECORDED_LIMIT,
      )
      state.contextNotes = [
        ...notes.filter(note => !beyondLimit.includes(note)),
        {
          id,
          seq,
          text: line({
            text,
            limit: REPORT_CHARS,
          }),
          task,
          recorded,
        },
      ]

      return
    }

    const retained = notes.filter(note => {
      return report || note.report || isNotice({ note }) || note.recorded || note.task !== task
    })
    const next: ContextNote = {
      id,
      seq,
      text: helper || verbatim ? text : line({
        text,
        limit: report ? REPORT_CHARS : CONTEXT_NOTE_CHARS,
      }),
      task,
      ...(event.type === 'titan.message' && event.data.quotaAccount
        ? { quotaAccount: event.data.quotaAccount } : {}),
    }

    if (routineWork) {
      next.routine = true
    }

    if (mainOnly) {
      next.mainOnly = true
    }

    if (heardOnce) {
      next.heardOnce = true
    }

    if (topic) {
      next.topic = topic
    }

    if (helper) {
      next.helper = true
    } else if (report) {
      next.from = event.actor
    }

    if (report) {
      next.report = true
      upsertWakeItem({
        state,
        note: next,
      })

      return
    }

    const pending = [
      ...retained,
      next,
    ]
    const routine = pending.filter(note => !note.report && !isNotice({ note }) && !note.recorded)
      .slice(-CONTEXT_NOTE_LIMIT)
    state.contextNotes = pending.filter(note => note.report || isNotice({ note }) || note.recorded
      || routine.includes(note))
  }

  for (const {
    id,
    kind,
    text,
    topic,
    wakes,
    staysOpenUntilProcessed,
  } of cardNews({ event })) {
    add({
      id,
      text,
      topic,
      report: wakes,
      recorded: !wakes,
      heardOnce: !staysOpenUntilProcessed,
      mainOnly: kind === 'reply',
    })
  }

  const upgradeNotes = event.type === 'titan.message' && event.id.startsWith(UPGRADE_NOTES_ID_PREFIX)
  const quotaNotes = event.type === 'titan.message' && !!event.data.quotaAccount

  if (reportActor({ actor: event.actor }) || upgradeNotes || quotaNotes) {
    if (event.type === 'titan.message' && !event.data.toOwner) {
      add({
        text: event.data.text,
        report: true,
        verbatim: upgradeNotes || quotaNotes,
        mainOnly: quotaNotes,
      })
    }
  }

  const card = state.cards[event.cardId]

  if (event.type === 'task.wait-resumed' && card?.wait?.id === event.data.wait) {
    add({ text: `${card.title}: worker resume queued. ${event.data.message.text}` })
  }

  if (event.type === 'titan.helper-finished') {
    const batch = state.helper?.runs[event.data.batch]

    for (const note of state.contextNotes ?? []) {
      if (note.report && batch?.seqs.includes(note.seq) && batch.tasks.includes(note.task ?? '')
        && !event.data.error && event.data.outcomes.some(outcome => outcome.task === note.task)) {
        note.helperAttempted = true
      }
    }

    state.contextNotes = state.contextNotes?.filter(note => !heardAndPassed({ note }))

    for (const outcome of event.data.outcomes) {
      const forTitan = needsMain({outcome})

      if (forTitan || outcome.silent === false) {
        add({
          id:`${event.id}:${outcome.task}`,
          task:outcome.task,
          text:outcome.summary,
          report:forTitan,
          helper:true,
          routine:!forTitan,
          mainOnly:forTitan,
        })
      }
    }
  }

  if (event.type === 'titan.updates-carried') {
    const delivered = state.helper?.delivered ?? 0

    for (const outcome of state.helper?.outcomes ?? []) {
      const alreadyRecorded = state.contextNotes?.some(note =>
        note.helper && note.seq === outcome.seq && note.task === outcome.task)

      if (needsMain({ outcome }) && outcome.seq > delivered && !alreadyRecorded) {
        add({
          id: `${event.id}:${outcome.seq}:${outcome.task}`,
          task: outcome.task,
          text: outcome.summary,
          report: true,
          helper: true,
          seq: outcome.seq,
        })
      }
    }
  }
}

export function contextReportStatus({
  note,
  state,
}: {
  note: ContextNote
  state: TitanState
}): 'handled' | 'helper handling' | 'helper checked' | 'unprocessed' | 'unhandled' {
  if (note.handled) {
    return 'handled'
  }

  if (note.shown) {
    return 'unprocessed'
  }

  if (note.helperAttempted) {
    return 'helper checked'
  }

  const leased = !note.helper && !note.mainOnly && activeHelperBatches({ state }).some(batch =>
    batch.seqs.includes(note.seq) || (note.task !== undefined && batch.tasks.includes(note.task)))

  return leased ? 'helper handling' : 'unhandled'
}

const escaped = ({ text }: { text: string }) => text.replace(
  /</g,
  '&lt;',
)

function noteLine({
  note,
  state,
  brief = false,
}: {
  note: ContextNote
  state: TitanState
  brief?: boolean
}): string {
  if (isNotice({ note })) {
    return escaped({ text: note.text })
  }

  if (!note.report) {
    return `- ${line({ text: escaped({ text: note.text }) })}`
  }

  const text = reportText({ note })
  const briefText = line({
    text,
    limit: BRIEF_UPDATE_CHARS,
  })

  const status = contextReportStatus({
    note,
    state,
  })
  const record = `- record ${JSON.stringify(note.id)}`

  if (note.helper) {
    const task = note.task ?? TITAN_CARD
    const mention = taskMention({
      id: task,
      title: state.cards[task]?.title ?? task,
    })
    const summary = note.text.length > OUTCOME_CHARS ? line({
      text: note.text,
      limit: OUTCOME_CHARS,
    }) : note.text

    return `${record} ${mention} [${status}]: ${escaped({ text: brief ? briefText : summary })}`
  }

  if (brief) {
    return `${record} ${note.task ?? 'no task'} [${status}]: ${escaped({ text: briefText })}`
  }

  const from = note.from ? ` (from ${note.from})` : ''
  const source = note.source && note.source !== note.id ? `; latest record ${JSON.stringify(note.source)}` : ''

  return `${record} ${note.task ?? 'no task'} [${status}]: ${escaped({ text })}${from}${source}`
}

export interface TurnNotes {
  updates: ContextNote[]
  inFull: Set<string>
  context: ContextNote[]
  recorded: ContextNote[]
  routine: ContextNote[]
  held: number
}

export function turnNotes({
  notes,
  state,
  read,
}: {
  notes: ContextNote[]
  state: TitanState
  read: ReadonlySet<string>
}): TurnNotes {
  const listable = notes.filter(note => isUpdate({ note })
    && !isHeardNews({ note }) && !settledCheckItem({
    state,
    note,
  }) && contextReportStatus({
    note,
    state,
  }) !== 'helper handling')
  const due = listable.filter(note => wakeItemDue({note}))
  const updates = [
    ...due.filter(note=>!note.shown),
    ...due.filter(note=>note.shown),
    ...listable.filter(note=>!wakeItemDue({note})),
  ]

  const isAlarm = ({ note }: { note: ContextNote }) => {
    if (note.heardOnce) {
      return true
    }

    return !!note.wake && !WORKER_REPORT_KINDS.includes(note.wake.kind)
  }

  const alarms = listable.filter(note => isAlarm({ note }))
  const reports = listable.filter(note => !alarms.includes(note))
  const newestUnread = reports.filter(note => !read.has(note.id)).toSorted((
    a,
    b,
  ) => b.seq - a.seq)
  const inFull = new Set(alarms.map(note => note.id))
  let used = 0

  for (const note of newestUnread) {
    const { length } = noteLine({
      note,
      state,
    })

    if (used && used + length > UPDATES_TURN_CHARS) {
      break
    }

    used += length
    inFull.add(note.id)
  }

  const routine = notes.filter(note => note.routine)
  const recorded = notes.filter(note => note.recorded)
  const others = notes.filter(note => !isUpdate({ note }) && !note.routine && !note.recorded
    && !isNotice({ note }))
  const context = [
    ...pendingNotices({ state }),
    ...others.slice(
      0,
      CONTEXT_TURN_LINES,
    ),
  ]

  return {
    updates,
    inFull,
    context,
    recorded,
    routine,
    held: others.length - context.length,
  }
}

function cardLine({
  note,
  state,
}: {
  note: ContextNote
  state: TitanState
}): string {
  const task = note.task ?? TITAN_CARD
  const mention = taskMention({
    id: task,
    title: state.cards[task]?.title ?? task,
  })

  return `- ${mention}: ${escaped({ text: line({ text: note.text }) })}`
}

function newestLines({
  notes,
  state,
  chars,
  omittedText,
}: {
  notes: ContextNote[]
  state: TitanState
  chars: number
  omittedText: string
}): string[] {
  const lines: string[] = []
  let used = 0

  for (const note of [...notes].reverse()) {
    const next = cardLine({
      note,
      state,
    })
    used += next.length

    if (lines.length && used > chars) {
      break
    }

    lines.push(next)
  }

  const omitted = notes.length - lines.length

  return omitted ? [
    ...lines,
    `- ${omitted} ${omittedText}`,
  ] : lines
}

function cardNewsLines({
  given: {
    updates,
    inFull,
    recorded,
  },
  state,
}: {
  given: TurnNotes
  state: TitanState
}): string[] {
  const whole = updates.filter(note => inFull.has(note.id))
  const notInAWholeReport = ({ note }: { note: ContextNote }) =>
    !whole.some(report => report.task === note.task && report.text.includes(note.text))
  const lines = [
    ...updates.filter(note => note.heardOnce).map(note => cardLine({
      note,
      state,
    })),
    ...newestLines({
      notes: recorded.filter(note => notInAWholeReport({ note })),
      state,
      chars: RECORDED_TURN_CHARS,
      omittedText: 'older ones omitted; `othrys task activity <task> --about decision,learning,next` lists them',
    }),
  ]

  return lines.length ? [
    'News of your cards, for awareness only; nothing to process:',
    ...lines,
  ] : []
}

export function contextNoteBlock({
  given,
  records,
  state,
}: {
  given: TurnNotes
  records: string
  state: TitanState
}): string {
  const {
    inFull,
    context,
    recorded,
    routine,
    held,
  } = given

  if (!given.updates.length && !context.length && !recorded.length && !routine.length) {
    return ''
  }

  const updates = given.updates.filter(note => !note.heardOnce)

  const render = ({ note }: { note: ContextNote }) => noteLine({
    note,
    state,
    brief: isUpdate({ note }) && !inFull.has(note.id),
  })
  const outcomes = updates.filter(note => note.helper).map(note => render({ note }))
  const lines = [
    ...updates.filter(note => !note.helper),
    ...context,
  ].map(note => render({ note }))

  if (outcomes.length) {
    lines.unshift(
      'Helper outcomes to relay or resolve, one line each. Resolve new decisions, changed scope and uncertainty. Do not repeat an existing automated result or owner wait:',
      ...outcomes,
    )
  }

  if (held) {
    lines.push(`- ${held} more context notes; read the remaining native records.`)
  }

  const onOneLine = updates.filter(note => !inFull.has(note.id))
  const cutToOneLine = onOneLine.some(note => reportText({ note }).length > BRIEF_UPDATE_CHARS)
  const savedCut = updates.some(note => note.text.split('\n').some(part => part.endsWith('…')))

  if (cutToOneLine || savedCut) {
    lines.push('- Reports here may be cut short; their full text is in each task\'s worker.log.')
  }

  if (updates.length) {
    lines.push(`All listed record IDs stay pending until you mark them processed. A helper-checked record is context for its outcome; do not repeat the helper action. Check each task's current state and act on what is still open. Run \`othrys titan processed <record-id>... --titan ${state.config?.id ?? 'default'}\` with the IDs you have dealt with.`)
  }

  lines.push(...cardNewsLines({
    given,
    state,
  }))

  if (routine.length) {
    lines.push(
      'Routine helper work, for awareness only; nothing to process:',
      ...newestLines({
        notes: routine,
        state,
        chars: ROUTINE_TURN_CHARS,
        omittedText: 'older routine notes omitted',
      }),
    )
  }

  return `<othrys-context>Since your last turn, from workers and the routine helper rather than the owner. Act on unhandled reports that need you. Reports marked handled, helper handling or helper checked and other notes are context. ${records}\n${lines.join('\n')}\n</othrys-context>`
}
