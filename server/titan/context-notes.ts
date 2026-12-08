import type { TitanEvent, TitanState } from '#core/model.ts'
import { askWording } from '#tasks/ask-state.ts'
import { ownerActor, reportActor } from '#core/actors.ts'
import { activeHelperBatches, needsMain } from '#routine-helper/state.ts'
import { TITAN_CARD } from './identity.ts'
import { taskMention } from './mentions.ts'

const CONTEXT_NOTE_LIMIT = 20
const CONTEXT_TURN_LINES = 8
const CONTEXT_NOTE_CHARS = 400
const OUTCOME_CHARS = 600
const ROUTINE_TURN_CHARS = 2000
const UPDATES_TURN_CHARS = 3000
const QUESTION_CHARS = 90
const ANSWER_CHARS = 180

export interface ContextNote {
  id: string
  seq: number
  text: string
  task?: string
  ownerAnswer?: boolean
  // An update: Titan's until it records it processed, unless the routine helper settled it.
  report?: boolean
  handled?: boolean
  from?: string
  helper?: boolean
  // What the routine helper did on its own, for Titan to read once.
  routine?: boolean
  // A turn put it in front of Titan; shown once such a turn also completed.
  presented?: boolean
  shown?: boolean
}

export const isUpdate = ({ note }: { note: ContextNote }) => note.report === true && !note.handled

// Helper outcomes Titan has not yet read to the end of a turn, which wake it and keep their tasks with it.
export function unshownHelperUpdates({ state }: { state: TitanState }): ContextNote[] {
  return (state.contextNotes ?? []).filter(note => note.helper && !note.shown)
}

// Older snapshots recorded owner answers without metadata.
const isOwnerAnswer = ({ note }: { note: ContextNote }) => note.ownerAnswer === true
  || (!note.report && note.text.startsWith('Owner answered '))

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
  if (event.type === 'titan.presented') {
    for (const note of state.contextNotes ?? []) {
      if (event.data.ids.includes(note.id)) {
        note.presented = true
      }
    }

    return
  }

  if (event.type === 'titan.processed') {
    state.contextNotes = state.contextNotes?.filter(note => !event.data.ids.includes(note.id))

    return
  }

  if (event.type === 'titan.context-delivered') {
    const delivered = new Set(event.data.ids)

    state.contextNotes = (state.contextNotes ?? []).filter(note => {
      if (!delivered.has(note.id)) {
        return true
      }

      if (!isUpdate({ note })) {
        return false
      }

      note.shown = true

      return true
    })
    state.titanHandledSeq = Math.max(
      state.titanHandledSeq ?? 0,
      event.data.through,
    )

    return
  }

  const add = ({
    id = event.id,
    text,
    task = event.type === 'titan.message' ? event.data.task : event.cardId,
    ownerAnswer = false,
    report = false,
    helper = false,
    routine: routineWork = false,
    seq = event.seq,
  }: {
    id?: string
    text: string
    task?: string
    ownerAnswer?: boolean
    report?: boolean
    helper?: boolean
    routine?: boolean
    seq?: number
  }) => {
    const notes = state.contextNotes ?? []

    if (notes.some(note => note.id === id)) {
      return
    }

    const retained = notes.filter(note => {
      return report || ownerAnswer || note.report || isOwnerAnswer({ note }) || note.task !== task
    })
    const next: ContextNote = {
      id,
      seq,
      // A helper summary is already one line, and Titan relays it word for word.
      text: helper ? text : line({ text }),
      task,
    }

    if (routineWork) {
      next.routine = true
    }

    if (helper) {
      next.helper = true
    } else if (report) {
      next.from = event.actor
    }

    if (ownerAnswer) {
      next.ownerAnswer = true
    }

    if (report) {
      next.report = true
    }

    const pending = [
      ...retained,
      next,
    ]
    const routine = pending.filter(note => !note.report && !isOwnerAnswer({ note }))
      .slice(-CONTEXT_NOTE_LIMIT)
    state.contextNotes = pending.filter(note => note.report || isOwnerAnswer({ note })
      || routine.includes(note))
  }

  if (reportActor({ actor: event.actor })) {
    if (event.type === 'titan.message') {
      add({
        text: event.data.text,
        report: true,
      })
    } else if (event.type === 'task.worker-line' && (
      event.data.code === 'needs-you' || event.data.code === 'blocked' || event.data.code === 'done'
      || event.data.code === 'reply'
    )) {
      add({
        text: `${event.data.code}: ${event.data.text}`,
        report: true,
      })
    }
  }

  if (event.type === 'task.steering.unanswered') {
    add({
      text: `unanswered: request ${event.data.message} got no reply; ${event.data.detail}`,
      report: true,
    })
  }

  const answered = ({
    id,
    task = event.cardId,
    title,
    question,
    answer,
  }: {
    id?: string
    task?: string
    title: string
    question: string
    answer: string
  }) => add({
    id,
    task,
    ownerAnswer: true,
    text: `Owner answered ${line({
      text: title,
      limit: QUESTION_CHARS,
    })}, "${line({
      text: question,
      limit: QUESTION_CHARS,
    })}": ${line({
      text: answer,
      limit: ANSWER_CHARS,
    })}`,
  })

  const card = state.cards[event.cardId]

  if (event.type === 'task.permission' && card && card.id !== TITAN_CARD
    && event.data.status === 'allow' && ownerActor({ actor: event.actor })) {
    const pending = card.permissions?.find(request => request.id === event.data.id
      && request.session === event.data.session && request.status === 'pending')

    for (const [
      index,
      answer,
    ] of (event.data.answers ?? []).entries()) {
      const question = pending?.questions?.[index]

      if (question) {
        answered({
          id: `${event.id}:${index}`,
          title: card.title,
          question: question.question,
          answer: answer.join('; '),
        })
      }
    }
  }

  if (event.type === 'task.wait-resumed' && card?.wait?.id === event.data.wait) {
    add({ text: `${card.title}: worker resume queued. ${event.data.message.text}` })
  }

  if (event.type === 'titan.helper-finished') {
    const batch = state.helper?.runs[event.data.batch]

    state.contextNotes = state.contextNotes?.filter(note => {
      if (!note.report || !batch?.seqs.includes(note.seq)) {
        return true
      }

      const outcome = event.data.error ? undefined
        : event.data.outcomes.find(outcome => outcome.task === note.task)

      if (outcome && needsMain({ outcome })) {
        return false
      }

      note.handled = outcome !== undefined

      return true
    })

    for (const outcome of event.data.outcomes) {
      const forTitan = needsMain({ outcome })

      if (forTitan || !outcome.silent) {
        add({
          id: `${event.id}:${outcome.task}`,
          task: outcome.task,
          text: outcome.summary,
          report: forTitan,
          helper: forTitan,
          routine: !forTitan,
        })
      }
    }
  }

  // Outcomes a server before processed updates still owed Titan.
  if (event.type === 'titan.updates-carried') {
    const delivered = state.helper?.delivered ?? 0

    for (const outcome of state.helper?.outcomes ?? []) {
      if (needsMain({ outcome }) && outcome.seq > delivered) {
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

  let task = event.cardId
  let question: string | undefined
  let answer: string | undefined
  let ownerAnswered = ownerActor({ actor: event.actor })

  if (event.type === 'card.replied' && event.data.state === 'queued' && event.data.decision) {
    if (card?.replies?.some(reply => reply.id === event.data.reply)) {
      return
    }

    question = event.data.answers
    answer = event.data.decision?.answer
    const source = event.data.decision.fromMessage

    const ownerMessage = source && state.titanMessages?.some(message => message.id === source.id
      && ownerActor({ actor: message.actor }))

    if (ownerMessage) {
      ownerAnswered = true
    }
  } else if (event.type === 'titan.message' && event.data.task) {
    task = event.data.task
    question = event.data.answers
    answer = event.data.text
  } else if (event.type === 'task.released') {
    question = event.data.answers
    answer = event.data.message.text
  }

  const target = state.cards[task]
  const ask = target?.asks?.find(ask => ask.id === question && !ask.answered)

  if (!ownerAnswered || task === TITAN_CARD || !target || !ask || answer === undefined) {
    return
  }

  answered({
    task,
    title: target.title,
    question: askWording({ ask }).question,
    answer,
  })
}

export function contextReportStatus({
  note,
  state,
}: {
  note: ContextNote
  state: TitanState
}): 'handled' | 'helper handling' | 'unprocessed' | 'unhandled' {
  if (note.handled) {
    return 'handled'
  }

  if (note.shown) {
    return 'unprocessed'
  }

  // A helper outcome is what the helper hands back, so a later batch on its task does not hold it.
  const leased = !note.helper && activeHelperBatches({ state }).some(batch =>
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
}: {
  note: ContextNote
  state: TitanState
}): string {
  if (!note.report) {
    return `- ${line({ text: escaped({ text: note.text }) })}`
  }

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

    return `${record} ${mention} [${status}]: ${escaped({ text: summary })}`
  }

  const from = note.from ? ` (from ${note.from})` : ''

  return `${record} ${note.task ?? 'no task'} [${status}]: ${escaped({ text: note.text })}${from}`
}

// What one turn lists: updates no completed turn has shown come first, so one left unprocessed never hides a new one.
export function turnNotes({
  notes,
  state,
}: {
  notes: ContextNote[]
  state: TitanState
}): {
  updates: ContextNote[]
  context: ContextNote[]
  routine: ContextNote[]
  held: number
} {
  const listable = notes.filter(note => isUpdate({ note }) && contextReportStatus({
    note,
    state,
  }) !== 'helper handling')
  const ordered = [
    ...listable.filter(note => !note.shown),
    ...listable.filter(note => note.shown),
  ]
  const updates: ContextNote[] = []
  let used = 0

  for (const note of ordered) {
    used += noteLine({
      note,
      state,
    }).length

    if (updates.length && used > UPDATES_TURN_CHARS) {
      break
    }

    updates.push(note)
  }

  const routine = notes.filter(note => note.routine)
  const others = notes.filter(note => !listable.includes(note) && !note.routine)
  const context = others.slice(
    0,
    CONTEXT_TURN_LINES,
  )

  return {
    updates,
    context,
    routine,
    held: listable.length - updates.length + others.length - context.length,
  }
}

// Newest first within their own budget; the older ones are only counted, and the records keep them all.
function routineLines({
  routine,
  state,
}: {
  routine: ContextNote[]
  state: TitanState
}): string[] {
  if (!routine.length) {
    return []
  }

  const lines: string[] = []
  let used = 0

  for (const note of [...routine].reverse()) {
    const task = note.task ?? TITAN_CARD
    const mention = taskMention({
      id: task,
      title: state.cards[task]?.title ?? task,
    })
    const next = `- ${mention}: ${escaped({ text: line({ text: note.text }) })}`
    used += next.length

    if (lines.length && used > ROUTINE_TURN_CHARS) {
      break
    }

    lines.push(next)
  }

  const omitted = routine.length - lines.length

  if (omitted) {
    lines.push(`- ${omitted} older routine notes omitted`)
  }

  return [
    'Routine helper work, for awareness only; nothing to process:',
    ...lines,
  ]
}

export function contextNoteBlock({
  notes,
  records,
  state,
}: {
  notes: ContextNote[]
  records: string
  state: TitanState
}): string {
  if (!notes.length) {
    return ''
  }

  const {
    updates,
    context,
    routine,
    held,
  } = turnNotes({
    notes,
    state,
  })
  const render = ({ note }: { note: ContextNote }) => noteLine({
    note,
    state,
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
    lines.push(`- ${held} more worker reports and context notes; read the remaining native records.`)
  }

  if (updates.length) {
    lines.push(`Records marked unhandled or unprocessed come back until you process them. Check each task's current state first, relay or act only on what is still open, then run \`othrys titan processed <record-id>... --titan ${state.config?.id ?? 'default'}\` with every one listed, settled or not.`)
  }

  lines.push(...routineLines({
    routine,
    state,
  }))

  return `<othrys-context>Since your last turn, from workers and the routine helper rather than the owner. Act on unhandled reports that need you. Reports marked handled or helper handling and other notes are context. ${records}\n${lines.join('\n')}\n</othrys-context>`
}
