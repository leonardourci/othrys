import { callOf, obj } from './calls.ts'
import { TITAN_CARD } from './identity.ts'
import { showsKind, type ThreadEntry, type ThreadPage } from './transcripts-read.ts'
import { transcriptCall } from '#workers/transcript-content.ts'

const parsedInput = ({ text }: { text: string }) => {
  try {
    return obj({ v: JSON.parse(text) })
  } catch {
    return {}
  }
}

const textId = ({ entry }: { entry: ThreadEntry }) => entry.messageId ?? entry.id

// One row per tool call or unanswered result, without text; a result on the same page joins its call.
function collapseTools({ entries }: { entries: ThreadEntry[] }): ThreadEntry[] {
  const texts = new Map<string, string>()

  for (const entry of entries) {
    if (entry.kind === 'tool') {
      texts.set(
        textId({ entry }),
        (texts.get(textId({ entry })) ?? '') + entry.text,
      )
    }
  }

  const rows: ThreadEntry[] = []
  const calls = new Map<string, ThreadEntry & { results: string[] }>()
  const seen = new Set<string>()

  for (const entry of entries) {
    if (entry.kind !== 'tool') {
      rows.push(entry)
      continue
    }

    const id = textId({ entry })

    if (seen.has(id)) {
      continue
    }

    seen.add(id)
    const collapsed: ThreadEntry = {
      ...entry,
      id,
      text: '',
      collapsed: true,
      messageId: undefined,
      part: undefined,
      continued: undefined,
    }
    const answered = entry.role === 'tool' && entry.call ? calls.get(entry.call) : undefined

    if (answered) {
      answered.results.push(id)
      continue
    }

    if (entry.role === 'tool') {
      rows.push(collapsed)
      continue
    }

    const call = {
      ...collapsed,
      summary: callOf(transcriptCall({
        id: entry.call ?? id,
        tool: entry.role,
        input: parsedInput({ text: texts.get(id)! }),
      })),
      results: [],
    }

    if (entry.call) {
      calls.set(
        entry.call,
        call,
      )
    }

    rows.push(call)
  }

  return rows
}

// The page as the browser gets it: hidden kinds left out, tool rows collapsed, and Titan's transcript rows,
// which the page only uses to page and find messages, without text.
export function wireThread({
  page,
  tools,
  thinking,
}: {
  page: ThreadPage
  tools: boolean
  thinking: boolean
}): ThreadPage {
  const shown = ({ entries }: { entries: ThreadEntry[] }) => collapseTools({
    entries: entries.filter(entry => showsKind({
      kind: entry.kind,
      tools,
      thinking,
    })),
  })
  const conversation = page.conversation

  return {
    ...page,
    entries: page.card === TITAN_CARD
      ? page.entries.filter(entry => entry.kind === 'message' || entry.kind === 'divider')
        .map(entry => ({
          ...entry,
          text: '',
        }))
      : shown({ entries: page.entries }),
    ...(conversation ? {
      conversation: {
        ...conversation,
        entries: shown({ entries: conversation.entries }),
        folds: Object.fromEntries(Object.entries(conversation.folds).map(([
          id,
          fold,
        ]) => [
          id,
          {
            ...fold,
            notes: shown({ entries: fold.notes }),
          },
        ])),
        trailing: Object.fromEntries(Object.entries(conversation.trailing).map(([
          id,
          entries,
        ]) => [
          id,
          shown({ entries }),
        ])),
      },
    } : {}),
  }
}
