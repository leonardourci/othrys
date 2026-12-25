import { setTimeout as sleep } from 'node:timers/promises'

const NEWEST_WITHIN_MS = 100

interface LastAnswer<Value> {
  value?: Value
  failed: boolean
}

export function lastAnswers<Value>() {
  const kept = new Map<string, LastAnswer<Value>>()
  const asking = new Map<string, Promise<LastAnswer<Value>>>()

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

    const newest = asking.get(key) ?? read().then(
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
    )
      .finally(() => asking.delete(key))
    asking.set(
      key,
      newest,
    )

    return Promise.race([
      newest,
      sleep(NEWEST_WITHIN_MS).then(last),
    ])
  }
}
