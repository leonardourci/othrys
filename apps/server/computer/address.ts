import { isAddressField } from './never-open.ts'
import { readSteps, rowOf, type Row, type Step } from './steps.ts'

const STOPPED_FOR_WINDOW = /^Stopped before action (\d+): window changed/m
const LOCAL_ADDRESS = /^(?:localhost|\d{1,3}(?:\.\d{1,3}){3})(?::\d+)?(?:[/?#]\S*)?$/i
const WRITES_TEXT = new Set([
  'type',
  'insert',
  'set',
])
const TYPES_ON = new Set([
  'insert',
  'key',
])

interface Sent {
  steps: Step[]
  rows: Row[]
}

const isOnAddress = ({
  step: { target },
  rows,
}: {
  step: Step
  rows: Row[]
}) => {
  const control = rowOf({
    target,
    rows,
  })

  return control !== undefined && isAddressField(control)
}

const isInAddress = ({
  steps,
  rows,
}: Sent) => {
  const last = steps.findLast(({ target }) => target)

  return last !== undefined && isOnAddress({
    step: last,
    rows,
  })
}

// KEEP: A click swaps Safari's address field for another one while a page is open, and the driver then stops before the text. Typing reaches the field without a click, in every browser tried.
export function withoutClickOnAddress({
  args,
  rows,
}: {
  args: Record<string, unknown>
  rows: Row[]
}): Record<string, unknown> {
  const { actions } = args
  const steps = readSteps({ actions })

  if (!steps || !Array.isArray(actions)) {
    return args
  }

  const isPressBeforeTyping = ({ index }: { index: number }) => {
    const step = steps[index]!
    const next = steps[index + 1]

    return step.kind === 'click' && next?.kind === 'type' && [
      step,
      next,
    ].every(each => isOnAddress({
      step: each,
      rows,
    }))
  }

  return {
    ...args,
    actions: actions.filter((
      _action,
      index,
    ) => !isPressBeforeTyping({ index })),
  }
}

// KEEP: Safari sometimes searches for an address on this computer instead of opening it, unless it is written out.
export const withScheme = ({
  actions,
  steps,
  rows,
}: Sent & { actions: unknown[] }) => actions.map((
  action,
  index,
) => {
  const {
    kind,
    value = '',
  } = steps[index]!
  const isTypedThere = WRITES_TEXT.has(kind) && isInAddress({
    steps: steps.slice(
      0,
      index + 1,
    ),
    rows,
  })

  if (!isTypedThere || !LOCAL_ADDRESS.test(value)) {
    return action
  }

  const address = `http://${value}`
  const content = (action as Record<string, unknown>)[kind]

  return {
    [kind]: typeof content === 'object' ? {
      ...content,
      value: address,
    } : address,
  }
})

export const opensAddress = ({
  steps,
  rows,
}: Sent) => steps.some((
  {
    kind,
    value,
  },
  index,
) => kind === 'key' && value === 'enter' && isInAddress({
  steps: steps.slice(
    0,
    index,
  ),
  rows,
}))

export const typesOnlyAddress = ({
  steps,
  rows,
}: Sent) => steps.some(({ kind }) => kind === 'type') && steps.every(step => !step.target || isOnAddress({
  step,
  rows,
}))

// KEEP: Typing an address opens the browser's list of suggestions. That is a window too, and the driver stops for each one that comes.
export function stoppedInAddress({
  text,
  steps,
  rows,
  from,
}: Sent & {
  text: string
  from: number
}): number | undefined {
  const [
    , stop = 1,
  ] = STOPPED_FOR_WINDOW.exec(text) ?? []
  const done = from + Number(stop) - 1
  const isStillInAddress = isInAddress({
    steps: steps.slice(
      0,
      done,
    ),
    rows,
  }) && steps.slice(done).every(({ kind }) => TYPES_ON.has(kind))

  return done > from && isStillInAddress ? done : undefined
}

export const pageRowIn = ({ rows }: { rows: Row[] }) => rows.find(({ role }) => role === 'AXWebArea')

export const pageIn = ({ rows }: { rows: Row[] }) => pageRowIn({ rows })?.label
