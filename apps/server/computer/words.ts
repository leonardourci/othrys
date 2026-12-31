import type { OnePress } from './rules.ts'
import { rowOf, type Row, type Step } from './steps.ts'

const LABEL_LENGTH = 48
const TEXT_FIELD = /Text|Search|Combo/
const PRESSED_KEYS: Record<string, string> = {
  enter: 'Enter',
  tab: 'Tab',
  escape: 'Escape',
  space: 'Space',
  backspace: 'Backspace',
  delete: 'Delete',
}
const SHORTCUTS: Record<string, string> = {
  find: 'Opens the search',
  select_all: 'Selects everything',
  save: 'Saves',
  undo: 'Undoes the last change',
}
const OTHER_STEPS: Record<string, string> = {
  insert: 'Types text',
  scroll: 'Scrolls',
  drag: 'Drags something',
  expect: 'Waits for the window',
}

const wordsFor = ({
  table,
  key = '',
}: {
  table: Record<string, string>
  key?: string
}) => Object.hasOwn(
  table,
  key,
) ? table[key] : undefined

export const quoted = ({ label }: { label: string }) => {
  const line = label.replaceAll(
    /\s+/g,
    ' ',
  )

  return `“${line.length > LABEL_LENGTH ? `${line.slice(
    0,
    LABEL_LENGTH - 1,
  )}…` : line}”`
}

// KEEP: The line comes from the step and the window's own labels. A name the window does not have is the agent's text, so it never shows, and neither does what is typed.
export function stepWords({
  step,
  rows,
  said,
}: {
  step: Step
  rows: Row[]
  said: OnePress[]
}): string {
  const control = rowOf({
    target: step.target,
    rows,
  })
  const yes = said.find(({ label }) => label === control?.label)
  const place = control?.label && quoted({ label: control.label })
  const holdsText = TEXT_FIELD.test(control?.role ?? '')

  switch (step.kind) {
    case 'click':
    case 'double_click':
    case 'right_click':
      return place
        ? `Presses ${place}${yes ? `, you said ${quoted({ label: yes.quote })}` : ''}`
        : 'Presses in the window'
    case 'type':
      return place ? `Types in ${place}` : 'Types in the window'
    case 'set':
      return place ? `${holdsText ? 'Types in' : 'Sets'} ${place}` : 'Changes a field'
    case 'key':
      return `Presses ${PRESSED_KEYS[step.value ?? ''] ?? 'a key'}`
    case 'shortcut':
      return wordsFor({
        table: SHORTCUTS,
        key: step.value,
      }) ?? 'Uses a shortcut'
    default:
      return wordsFor({
        table: OTHER_STEPS,
        key: step.kind,
      }) ?? 'Works in the window'
  }
}
