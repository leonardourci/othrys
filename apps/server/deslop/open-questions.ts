import { readFileSync } from 'node:fs'
import { fieldsOf } from './json-fields.ts'

export interface OpenQuestions {
  open: number
  blockers: number
  file: string
}

export interface ReviewQuestion {
  tag: string
  file: string
  question: string
  recommendation: string
  answer: string
}

const HEADING = /^## Q\d+ \[(\w+)\] (\w+)\s*$/
const FIELD = /^(File|Asked|Question|Options|Recommendation|Patch|Answer): ?(.*)$/

export function questionsOf({ value }: { value: unknown }): OpenQuestions | undefined {
  const {
    open,
    blockers,
    file,
  } = fieldsOf({ value })

  if (typeof open !== 'number' || typeof blockers !== 'number' || typeof file !== 'string' || open === 0) {
    return undefined
  }

  return {
    open,
    blockers,
    file,
  }
}

interface QuestionBlock {
  tag: string
  state: string
  fields: Record<string, string>
}

function questionBlocks({ text }: { text: string }): QuestionBlock[] {
  const blocks: QuestionBlock[] = []
  let field = ''

  for (const line of text.split('\n')) {
    const heading = HEADING.exec(line)
    const block = blocks.at(-1)

    if (heading) {
      blocks.push({
        tag: heading[1]!,
        state: heading[2]!,
        fields: {},
      })
      field = ''

      continue
    }

    // KEEP: an answer may hold any text, also a line that looks like another field.
    const named = field === 'Answer' ? null : FIELD.exec(line)

    if (named && block) {
      field = named[1]!
      block.fields[field] = named[2]!
    } else if (field && block) {
      block.fields[field] += `\n${line}`
    }
  }

  return blocks
}

function questionsText({ file }: { file: string }): string {
  try {
    return readFileSync(
      file,
      'utf8',
    )
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return ''
    }

    throw error
  }
}

// The questions this review asked, and older ones that are still open.
export function readQuestions({
  file,
  run,
}: {
  file: string
  run: string
}): ReviewQuestion[] {
  const field = ({
    block,
    name,
  }: {
    block: QuestionBlock
    name: string
  }) => (block.fields[name] ?? '').trim()

  return questionBlocks({ text: questionsText({ file }) })
    .filter(block => block.state === 'open' || field({
      block,
      name: 'Asked',
    }).includes(run))
    .map(block => ({
      tag: block.tag,
      file: field({
        block,
        name: 'File',
      }),
      question: field({
        block,
        name: 'Question',
      }),
      recommendation: field({
        block,
        name: 'Recommendation',
      }),
      answer: field({
        block,
        name: 'Answer',
      }),
    }))
}
