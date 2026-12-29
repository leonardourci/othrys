import { leadingTask, type TurnTiming } from './chat-messages.ts'
import { repeatsRefusal } from './refusal.ts'
import type { ThreadEntry, ThreadPage } from './transcripts-read.ts'

export interface Turn {
  input?: ThreadEntry
  entries: ThreadEntry[]
}

const agentText = ({ entry }: { entry: ThreadEntry }) => entry.kind === 'message' && entry.role.startsWith('assistant')

const isReply = ({ entry }: { entry: ThreadEntry }) => agentText({ entry })
  && !entry.hidden && entry.text.trim() !== ''

export function foldTurns({
  turns,
  running,
  tools,
  thinking,
  shownAt = ({ entry }) => entry.at,
}: {
  turns: Turn[]
  running?: Turn
  tools: boolean
  thinking: boolean
  shownAt?({ entry }: { entry: ThreadEntry }): string | undefined
}) {
  const entries: ThreadEntry[] = []
  const steps = new Map<string, ThreadEntry[]>()
  const trailing = new Map<string, ThreadEntry[]>()
  const timings = new Map<string, TurnTiming>()
  const lastReplies = new Map<Turn, ThreadEntry>()

  for (const turn of turns) {
    const replies = turn.entries.filter(entry => isReply({ entry }))
    const last = replies.at(-1)
    const standing = new Set(replies.filter(entry => entry === last || entry.final === true))
    const folding = new Set(replies)
    const input = turn.input?.hidden ? undefined : turn.input
    let folded: ThreadEntry[] = []

    const joinRefusal = ({
      before,
      entry,
    }: {
      before: ThreadEntry
      entry: ThreadEntry
    }) => {
      const notes = steps.get(before.id)

      if (notes) {
        steps.delete(before.id)
        steps.set(
          entry.id,
          notes,
        )
      }

      entries[entries.length - 1] = {
        ...entry,
        refusals: (before.refusals ?? 0) + (entry.refusals ?? 0),
      }
    }

    const show = ({ entry }: { entry: ThreadEntry }) => {
      const before = entries.at(-1)

      if (before && !folded.length && !trailing.has(before.id) && repeatsRefusal({
        before,
        entry,
      })) {
        joinRefusal({
          before,
          entry,
        })

        return
      }

      if (folded.length) {
        steps.set(
          entry.id,
          folded,
        )
      }

      folded = []
      entries.push(entry)
    }

    if (input) {
      entries.push(input)
    }

    for (const entry of turn.entries) {
      if (entry.role === 'Othrys') {
        show({
          entry: {
            ...entry,
            hidden: false,
          },
        })
        continue
      }

      const trace = tools && entry.kind === 'tool' || thinking && entry.kind === 'thinking'

      if (entry.hidden || !trace && !folding.has(entry)) {
        continue
      }

      if (standing.has(entry)) {
        show({ entry })
      } else {
        folded.push(entry)
      }
    }

    const anchor = entries.at(-1)

    if (folded.length && anchor) {
      trailing.set(
        anchor.id,
        [
          ...trailing.get(anchor.id) ?? [],
          ...folded,
        ],
      )
    }

    if (!last) {
      continue
    }

    lastReplies.set(
      turn,
      last,
    )
    const start = input?.kind === 'message' ? shownAt({ entry: input }) : undefined

    if (start && last.at && turn !== running) {
      timings.set(
        last.id,
        {
          start,
          end: last.at,
          task: leadingTask({ entry: last }),
        },
      )
    }
  }

  return {
    entries,
    steps,
    trailing,
    timings,
    lastReplies,
  }
}

const isStep = ({ entry }: { entry: ThreadEntry }) => entry.kind === 'tool' || entry.kind === 'thinking'
  || agentText({ entry })

const waitsForWorker = ({ input }: Pick<Turn, 'input'>) => input?.receipt === 'queued' || input?.receipt === 'failed'

export function workerConversation({
  entries,
  working,
  tools,
  thinking,
}: {
  entries: ThreadEntry[]
  working: boolean
  tools: boolean
  thinking: boolean
}): Omit<NonNullable<ThreadPage['conversation']>, 'through'> {
  const turns: Turn[] = [{ entries: [] }]

  for (const entry of entries) {
    if (isStep({ entry })) {
      turns.at(-1)!.entries.push(entry)
    } else {
      turns.push({
        input: entry,
        entries: [],
      })
    }
  }

  const folded = foldTurns({
    turns,
    running: working ? turns.findLast(({ input }) => !waitsForWorker({ input })) : undefined,
    tools,
    thinking,
  })

  return {
    entries: folded.entries,
    folds: Object.fromEntries([...folded.steps].map(([
      id,
      notes,
    ]) => [
      id,
      {
        tasks: [],
        notes,
      },
    ])),
    timings: Object.fromEntries(folded.timings),
    trailing: Object.fromEntries(folded.trailing),
  }
}
