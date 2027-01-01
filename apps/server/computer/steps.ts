export interface Row {
  row?: number
  role: string
  label?: string
  value?: string
  // KEEP: Its number does not fit the order of the list, so a text in the window may have written it.
  doubtful?: true
}

export type Target = { row: number } | { name: string } | { point: [number, number] }

export interface Step {
  kind: string
  target?: Target
  value?: string
}

const KEYS = new Set([
  'enter',
  'tab',
  'escape',
  'space',
  'backspace',
  'delete',
  'home',
  'end',
  'pageup',
  'pagedown',
  'up',
  'down',
  'left',
  'right',
])
const OTHER_NAMES: Record<string, string> = {
  return: 'enter',
  esc: 'escape',
}

const ROW = /^\s*- (?:\[(\d+)\] )?(AX\w+)(.*)$/
// KEEP: Each part ends where the next one starts, since a page's own words may hold quotes and brackets.
const NAME = /^ "(.*?)(?:"(?= = "| \(| \[|$)|$)/
const VALUE = /^(?: "(?:.*?)")? = "(.*?)(?:"(?= \(| \[|$)|$)/
const VALUE_START = /^.*? = "/
// KEEP: Behind a text of many lines, on its last one.
const VALUE_END = /"(?: \([^"]*\))?(?: \[.*\])?$/
const DESCRIPTION = / \((.*?)\)(?= \[|$)/
const PLACEHOLDER = / \[.*?placeholder="(.*?)"/
const INVISIBLE_MARKS = /[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g
const UNTARGETED = new Set([
  'insert',
  'shortcut',
  'scroll',
  'drag',
  'menu',
  'hover',
  'expect',
])
const TARGETED = new Set([
  'click',
  'double_click',
  'right_click',
  'set',
  'type',
])
const PRESSES = new Set([
  'click',
  'double_click',
  'right_click',
])

// KEEP: macOS gives the three buttons of a window no name. They stand together right below the window, in this order.
export const FULL_SCREEN = 'Make window full screen'
const WINDOW_BUTTONS: Record<string, string> = {
  AXCloseButton: 'Close window',
  AXFullScreenButton: FULL_SCREEN,
  AXMinimizeButton: 'Minimize window',
}
export const WINDOW_BUTTON_NAMES = Object.values(WINDOW_BUTTONS)
const NAMELESS_BUTTONS = /^ - \[\d+\] AXButton(?: \[.*)?(?:\n - \[\d+\] AXButton(?: \[.*)?)*$/gm

export const isWindowButton = ({ label = '' }: { label?: string }) => WINDOW_BUTTON_NAMES.includes(label)

export const windowButtonNames = ({ query }: { query: string }): string[] => {
  const terms = query.toLowerCase().split('|')
    .map(term => term.trim())
    .filter(Boolean)

  return WINDOW_BUTTON_NAMES.filter(name => terms.some(term => name.toLowerCase().includes(term)))
}

export const withWindowButtons = ({ text }: { text: string }): string => text.replace(
  NAMELESS_BUTTONS,
  found => {
    const rows = found.split('\n')

    return rows.length === WINDOW_BUTTON_NAMES.length ? rows.map((
      row,
      index,
    ) => row.replace(
      'AXButton',
      `AXButton "${WINDOW_BUTTON_NAMES[index]}"`,
    )).join('\n') : found
  },
)

const cleaned = ({ text }: { text?: string }) => text?.replaceAll(
  INVISIBLE_MARKS,
  '',
).trim() || undefined

function risingNumbers({ numbers }: { numbers: number[] }): Set<number> {
  const lengths: number[] = []

  for (const [
    index,
    number,
  ] of numbers.entries()) {
    const before = lengths.filter((
      _,
      earlier,
    ) => numbers[earlier]! < number)
    lengths[index] = 1 + Math.max(
      0,
      ...before,
    )
  }

  const kept = new Set<number>()
  let wanted = Math.max(
    0,
    ...lengths,
  )
  let limit = Number.POSITIVE_INFINITY

  for (let index = numbers.length - 1; index >= 0; index--) {
    if (lengths[index] === wanted && numbers[index]! < limit) {
      kept.add(index)
      limit = numbers[index]!
      wanted--
    }
  }

  return kept
}

// KEEP: The driver numbers its controls from top to bottom and copies a window's texts as they are, line breaks included.
// A text with a line such as `- [57] AXButton "Open photo"` therefore reads like a row, but does not fit the order or is there twice.
function markDoubtful({ rows }: { rows: Row[] }): Row[] {
  const numbered = rows.filter(({ row }) => row !== undefined)
  const numbers = numbered.map(({ row }) => row!)
  const rising = risingNumbers({ numbers })
  const doubtful = new Set(numbered.filter((
    { row },
    index,
  ) => !rising.has(index) || numbers.indexOf(row!) !== numbers.lastIndexOf(row!)))

  return rows.map(row => doubtful.has(row) ? {
    ...row,
    doubtful: true,
  } : row)
}

// KEEP: The driver lists a window's controls one per line, such as `- [2] AXButton (Delete) [id=Delete actions=[press]]`.
export function readRows({ text }: { text: string }): Row[] {
  const rows: Row[] = []

  for (const line of text.split('\n')) {
    const [
      , row,
      role,
      rest = '',
    ] = ROW.exec(line) ?? []
    const last = rows.at(-1)

    if (role) {
      rows.push({
        row: row === undefined ? undefined : Number(row),
        role,
        label: cleaned({ text: NAME.exec(rest)?.[1] })
          ?? cleaned({ text: DESCRIPTION.exec(rest)?.[1] })
          ?? cleaned({ text: PLACEHOLDER.exec(rest)?.[1] }),
        value: cleaned({ text: VALUE.exec(rest)?.[1] }),
      })
    } else if (last?.value !== undefined) {
      last.value += `\n${line.replace(
        VALUE_END,
        '',
      )}`
    }
  }

  return markDoubtful({ rows })
}

export const isRow = ({ line }: { line: string }) => ROW.test(line)

export const quotedValueOf = ({ text }: { text: string }) => VALUE_START.test(text) ? cleaned({
  text: text.replace(
    VALUE_START,
    '',
  ).replace(
    VALUE_END,
    '',
  ),
}) : undefined

export interface Element {
  element_index: number
  parent_index?: number
  automation_id?: string
  frame?: {
    x: number
    y: number
    w: number
    h: number
  }
  role: string
  subrole?: string
  title?: string
  description?: string
  placeholder?: string
  value?: string
}

// KEEP: The driver leaves out the hint of a field that holds a text.
export const rowTextAsDriverWritesIt = ({
  element_index: number,
  role,
  subrole = '',
  title = WINDOW_BUTTONS[subrole],
  value,
  description,
  placeholder,
}: Element) => [
  `- [${number}] ${role}`,
  title === undefined ? '' : ` "${title}"`,
  value === undefined ? '' : ` = "${value}"`,
  description === undefined || description === title ? '' : ` (${description})`,
  placeholder === undefined || value?.trim() ? '' : ` [placeholder="${placeholder}"]`,
].join('')

const firstLine = ({ text }: { text?: string }) => text?.split('\n')[0]

function isSameControl({
  seen,
  now,
}: {
  seen: Row
  now: Row
}): boolean {
  if (seen.role !== now.role || seen.label !== now.label) {
    return false
  }

  const isToldByValue = seen.label === undefined && seen.value !== undefined

  return !isToldByValue || firstLine({ text: seen.value }) === firstLine({ text: now.value })
}

// KEEP: A look through a query, or one the driver cut, may show a line of a page's text and not the row whose number it bears.
// The driver presses what had that number when the agent looked, so a row counts only while the window still has the same control there.
export function confirmedByWindow({
  rows,
  elements,
}: {
  rows: Row[]
  elements: Element[]
}): Row[] {
  const byNumber = new Map(elements.map(element => [
    element.element_index,
    element,
  ]))

  return rows.map(seen => {
    if (seen.row === undefined) {
      return seen
    }

    const element = byNumber.get(seen.row)
    const [now] = element ? readRows({ text: rowTextAsDriverWritesIt(element) }) : []
    const isThere = now !== undefined && isSameControl({
      seen,
      now,
    })

    return isThere ? {
      row: seen.row,
      role: seen.role,
      label: seen.label,
      value: seen.label === undefined ? seen.value : now.value,
    } : {
      ...seen,
      doubtful: true,
    }
  })
}

export const namesControl = ({ target }: Step) => target !== undefined && !('point' in target)

function readTarget({ value }: { value: unknown }): Target | undefined {
  if (typeof value !== 'object' || value === null) {
    return undefined
  }

  const {
    row,
    name,
    point,
  } = value as Record<string, unknown>
  const given = [
    row,
    name,
    point,
  ].filter(part => part !== undefined)

  if (given.length !== 1) {
    return undefined
  }

  if (typeof row === 'number') {
    return { row }
  }

  if (typeof name === 'string') {
    return { name }
  }

  const [
    x,
    y,
    ...more
  ]: unknown[
  ] = Array.isArray(point) ? point : []

  return typeof x === 'number' && typeof y === 'number' && !more.length ? {
    point: [
      x,
      y,
    ],
  } : undefined
}

function readStep({ value }: { value: unknown }): Step | undefined {
  const [
    entry,
    ...others
  ] = typeof value === 'object' && value !== null ? Object.entries(value) : []

  if (!entry || others.length) {
    return undefined
  }

  const [
    kind,
    content,
  ] = entry

  if (kind === 'key') {
    const key = String(content).toLowerCase()
    const name = OTHER_NAMES[key] ?? key

    return KEYS.has(name) ? {
      kind,
      value: name,
    } : undefined
  }

  if (UNTARGETED.has(kind)) {
    return {
      kind,
      value: typeof content === 'string' ? content : undefined,
    }
  }

  if (!TARGETED.has(kind)) {
    return undefined
  }

  const target = readTarget({ value: content })
  const text = (content as { value?: unknown } | null)?.value
  const complete = PRESSES.has(kind) || typeof text === 'string'

  return target && complete ? {
    kind,
    target,
    value: typeof text === 'string' ? text : undefined,
  } : undefined
}

// KEEP: The driver also takes shorter spellings its schema does not show. A step Othrys cannot read is refused, so none passes unseen.
export function readSteps({ actions }: { actions: unknown }): Step[] | undefined {
  if (!Array.isArray(actions)) {
    return actions === undefined ? [] : undefined
  }

  const steps = actions.map(value => readStep({ value }))

  return steps.every(step => step !== undefined) ? steps : undefined
}

const CARET_KINDS = new Set([
  'insert',
  'key',
  'shortcut',
])

// KEEP: Loose keys go to the window that has the caret, while a row names its own field.
export const usesCaret = ({
  kind,
  value = '',
}: Step) => CARET_KINDS.has(kind) || /[\n\r]/.test(value)

const APP_LIST = /frontmost first: (\[.*\])\. Selected/

export function windowInFront({ text }: { text: string }): {
  pid: number
  window: number
} | undefined {
  const list = APP_LIST.exec(text)?.[1]

  if (!list) {
    return undefined
  }

  const [first] = JSON.parse(list) as {
    pid: number
    window_id: number
    windows: {
      front: boolean
      window_id: number
    }[]
  }[]

  return first && {
    pid: first.pid,
    window: first.windows.find(({ front }) => front)?.window_id ?? first.window_id,
  }
}

// KEEP: The one row a step means. A name counts only when a single control has exactly that label: the driver would also take one that merely starts a word with it.
export function rowOf({
  target,
  rows,
}: {
  target?: Target
  rows: Row[]
}): Row | undefined {
  if (!target || 'point' in target) {
    return undefined
  }

  if ('row' in target) {
    return rows.find(({ row }) => row === target.row)
  }

  const name = target.name.trim().toLowerCase()
  const [
    named,
    ...others
  ] = rows.filter(({
    row,
    label,
  }) => row !== undefined && label?.toLowerCase() === name)

  return others.length ? undefined : named
}

export const byRow = ({
  actions,
  steps,
  rows,
}: {
  actions: unknown[]
  steps: Step[]
  rows: Row[]
}) => actions.map((
  action,
  index,
) => {
  const {
    kind,
    target,
  } = steps[index]!

  if (!target || !('name' in target)) {
    return action
  }

  const content = (action as Record<string, Record<string, unknown>>)[kind]!

  return {
    [kind]: {
      ...content,
      name: undefined,
      row: rowOf({
        target,
        rows,
      })?.row,
    },
  }
})
