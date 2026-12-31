import { isText } from './rules.ts'
import { isRow, quotedValueOf, readRows, type Row } from './steps.ts'

const FIELD = /^\s*- AXTextArea /

// KEEP: A terminal is one text without a row number, so no step can press it first, and what is typed can go nowhere else.
// Its output may hold lines that look like rows. So its end is found from below: the last line that is no row of the window.
export function readTerminal({ text }: { text: string }): Row | undefined {
  const lines = text.trimEnd().split('\n')
  const start = lines.findIndex(line => FIELD.test(line))

  if (start === -1) {
    return undefined
  }

  const end = Math.max(
    start,
    lines.findLastIndex(line => !isRow({ line })),
  )
  const others = [
    ...lines.slice(
      0,
      start,
    ),
    ...lines.slice(end + 1),
  ]
  const holdsOtherText = readRows({ text: others.join('\n') }).some(isText)
  const field = lines.slice(
    start,
    end + 1,
  ).join('\n')
  const [first] = readRows({ text: lines[start]! })

  return holdsOtherText ? undefined : {
    role: 'AXTextArea',
    label: first?.label,
    value: quotedValueOf({ text: field }),
  }
}
