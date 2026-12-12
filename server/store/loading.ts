import { setImmediate } from 'node:timers/promises'

export function finishLoading<Value>({ steps }: { steps: Generator<void, Value> }): Value {
  let step = steps.next()

  while (!step.done) {
    step = steps.next()
  }

  return step.value
}

export async function finishLoadingAsync<Value>({
  steps,
}: { steps: Generator<void, Value> }): Promise<Value> {
  let step = steps.next()

  while (!step.done) {
    await setImmediate()
    step = steps.next()
  }

  return step.value
}
