import { setImmediate } from 'node:timers/promises'

// The longest a load holds the loop before it yields.
export const LOADING_YIELD_MS = 8

export function finishLoading<Value>({ steps }: { steps: Generator<void, Value> }): Value {
  let step = steps.next()

  while (!step.done) {
    step = steps.next()
  }

  return step.value
}

export async function finishLoadingAsync<Value>({
  steps,
  yieldAfterMs = 0,
}: {
  steps: Generator<void, Value>
  yieldAfterMs?: number
}): Promise<Value> {
  let step = steps.next()
  let nextYield = performance.now() + yieldAfterMs

  while (!step.done) {
    if (performance.now() >= nextYield) {
      await setImmediate()
      nextYield = performance.now() + yieldAfterMs
    }

    step = steps.next()
  }

  return step.value
}
