import { obj, type ToolCall } from '#titan/calls.ts'
import type { ThreadEntry } from '#titan/transcripts-read.ts'
import { actionLabel, type ActionLabel } from './action-label.ts'
import { shellCommand, type OthrysLookup } from './othrys-action.ts'

// The server sends each tool call collapsed, with its result rows' ids; their text is read when the row opens.
interface ToolRow {
  kind: 'tool'
  entry: ThreadEntry
  call?: ToolCall
  // The rows whose text the opened row reads: the call first when there is one, then its results.
  texts: string[]
}

export type TraceRow = ToolRow | {
  kind: 'thinking'
  entry: ThreadEntry
}

export type ProgressRow = TraceRow | {
  kind: 'message'
  entry: ThreadEntry
}

const parsedInput = ({ text }: { text: string }) => {
  try {
    return obj({ v: JSON.parse(text) })
  } catch {
    return undefined
  }
}

// What an opened row shows: the shell command, else the call's input as indented JSON, and its output.
export function openedTool({
  row,
  texts,
}: {
  row: ToolRow
  texts: Record<string, string>
}): {
  input?: string
  output?: string
} {
  const [
    first,
    ...results
  ] = row.texts
  const outputs = row.call ? results : row.texts
  const callText = row.call && first !== undefined ? texts[first] : undefined
  const output = outputs.flatMap(id => texts[id] ? [texts[id]] : []).join('\n')

  if (callText === undefined) {
    return { output: output || undefined }
  }

  const input = parsedInput({ text: callText })

  return {
    input: shellCommand({ text: callText }) ?? (input ? JSON.stringify(
      input,
      null,
      2,
    ) : callText),
    output: output || undefined,
  }
}

// One row per update; a tool's results already ride on its call's row.
export function progressRows({ notes }: { notes: ThreadEntry[] }): ProgressRow[] {
  return notes.flatMap<ProgressRow>(entry => {
    // Redacted thinking has no words to show.
    if (entry.kind === 'thinking') {
      return entry.text.trim() ? [
        {
          kind: 'thinking',
          entry,
        },
      ] : []
    }

    return entry.kind === 'tool' ? [
      {
        kind: 'tool',
        entry,
        call: entry.summary,
        texts: [
          entry.id,
          ...entry.results ?? [],
        ],
      },
    ] : [
      {
        kind: 'message',
        entry,
      },
    ]
  })
}

const THINKING: ActionLabel = {
  icon: 'thinking',
  sentence: ['Thinking'],
}

// The same words the worker cards use for a call, so a progress row never shows raw input.
export function progressLabel({
  row,
  lookup,
}: {
  row: TraceRow
  lookup: OthrysLookup
}): ActionLabel {
  if (row.kind === 'thinking') {
    return THINKING
  }

  const named = row.call && actionLabel({
    action: {
      calls: [row.call],
      done: true,
    },
    lookup,
  })

  if (named) {
    return named
  }

  return {
    icon: 'tool',
    sentence: [row.call ? `Used ${row.call.tool}` : 'Tool output'],
  }
}
