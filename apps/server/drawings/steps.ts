export const MOST_STEPS = 30
export const LONGEST_SELECTOR = 600

// A press on an element, or what the owner filled in there.
export type Step = string | [selector: string, filledIn: string]

const isShort = ({ value }: { value: unknown }) => typeof value === 'string' && value.length <= LONGEST_SELECTOR

const isStep = ({ value }: { value: unknown }) => Array.isArray(value)
  ? value.length === 2 && value.every(part => isShort({ value: part }))
  : isShort({ value })

export function stepsFrom({ value }: { value: unknown }): Step[] | undefined {
  const known = Array.isArray(value) && value.length <= MOST_STEPS
    && value.every(step => isStep({ value: step }))

  return known ? value : undefined
}
