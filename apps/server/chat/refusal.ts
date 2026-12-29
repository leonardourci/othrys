import { obj, shortened } from './calls.ts'
import type { ThreadEntry } from './transcripts-read.ts'

const SUMMARY_MAX = 200

function messageInJson({ text }: { text: string }): string | undefined {
  const json = text.slice(
    text.indexOf('{'),
    text.lastIndexOf('}') + 1,
  )

  try {
    const answer = obj({ v: JSON.parse(json) })
    const message = obj({ v: answer.error }).message ?? answer.message

    return typeof message === 'string' ? message : undefined
  } catch (error) {
    if (error instanceof SyntaxError) {
      return undefined
    }

    throw error
  }
}

// One line for the chat: the first sentence of an answer in JSON, else the first line as it is.
export function refusalSummary({ text }: { text: string }): string {
  const message = messageInJson({ text })
  const [summary = ''] = message === undefined ? text.trim().split('\n') : message.trim().split(/(?<=[.!?])\s/)

  return shortened({
    text: summary.replace(
      /\.$/,
      '',
    ),
    max: SUMMARY_MAX,
  })
}

export const repeatsRefusal = ({
  before,
  entry,
}: {
  before?: ThreadEntry
  entry: ThreadEntry
}): boolean => before?.refusals !== undefined && entry.refusals !== undefined
  && refusalSummary(before) === refusalSummary(entry)
