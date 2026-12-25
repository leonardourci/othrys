import { callOf, obj } from './calls.ts'
import { TITAN_CARD } from '#titan/identity.ts'
import { showsKind, threadToolCallKey, type ThreadEntry, type ThreadPage } from './transcripts-read.ts'
import { transcriptCall } from '#workers/transcript-content.ts'

const parsedInput = ({ text }: { text: string }) => {
  try {
    return obj({ v: JSON.parse(text) })
  } catch (error) {
    if (error instanceof SyntaxError) {
      return {}
    }

    throw error
  }
}

const textId = ({ entry }: { entry: ThreadEntry }) => entry.messageId ?? entry.id

export function toolSummary({
  entry,
  text = entry.text,
}: {
  entry: ThreadEntry
  text?: string
}) {
  return entry.summary ?? callOf(transcriptCall({
    id: entry.call ?? textId({ entry }),
    tool: entry.role,
    input: parsedInput({ text }),
  }))
}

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

  for (const entry of entries) {
    if (entry.kind !== 'tool') {
      rows.push(entry)
      continue
    }

    const id = textId({ entry })

    const text = texts.get(id)

    if (text === undefined) {
      continue
    }

    texts.delete(id)
    const collapsed: ThreadEntry = {
      ...entry,
      id,
      text: '',
      collapsed: true,
      output: undefined,
      messageId: undefined,
      part: undefined,
      continued: undefined,
    }
    const key = threadToolCallKey({ entry })
    const answered = entry.role === 'tool' && entry.call ? calls.get(key) : undefined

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
      summary: toolSummary({
        entry,
        text,
      }),
      results: [],
    }

    if (entry.call) {
      calls.set(
        key,
        call,
      )
    }

    rows.push(call)
  }

  return rows
}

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
