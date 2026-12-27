import { setImmediate } from 'node:timers/promises'

const LOADING_YIELD_MS = 8

export function finishLoading<Value>({ steps }: { steps: Generator<void, Value> }): Value {
  let step = steps.next()

  while (!step.done) {
    step = steps.next()
  }

  return step.value
}

export async function finishLoadingAsync<Value>({
  steps,
}: {
  steps: Generator<void, Value>
}): Promise<Value> {
  let step = steps.next()
  let nextYield = performance.now() + LOADING_YIELD_MS

  while (!step.done) {
    if (performance.now() >= nextYield) {
      await setImmediate()
      nextYield = performance.now() + LOADING_YIELD_MS
    }

    step = steps.next()
  }

  return step.value
}
