import { setTimeout as sleep } from 'node:timers/promises'

const NEWEST_WITHIN_MS = 100

interface LastAnswer<Value> {
  value?: Value
  failed: boolean
}

// Asks again each time, but answers with what the last question brought when the new answer is not there soon.
export function lastAnswers<Value>() {
  const kept = new Map<string, LastAnswer<Value>>()

  return ({
    key,
    read,
  }: {
    key: string
    read(): Promise<Value>
  }): Promise<LastAnswer<Value>> => {
    const last = (): LastAnswer<Value> => kept.get(key) ?? { failed: false }

    const keep = ({ answer }: { answer: LastAnswer<Value> }) => {
      kept.set(
        key,
        answer,
      )

      return answer
    }

    return Promise.race([
      read().then(
        value => keep({
          answer: {
            value,
            failed: false,
          },
        }),
        () => keep({
          answer: {
            ...last(),
            failed: true,
          },
        }),
      ),
      sleep(NEWEST_WITHIN_MS).then(last),
    ])
  }
}
