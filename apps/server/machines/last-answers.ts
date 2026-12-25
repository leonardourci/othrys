import { setTimeout as sleep } from 'node:timers/promises'

const NEWEST_WITHIN_MS = 100
const SLOW_AFTER_MS = 50

interface LastAnswer<Value> {
  value?: Value
  failed: boolean
}

export function lastAnswers<Value>() {
  const kept = new Map<string, LastAnswer<Value>>()
  const asking = new Map<string, {
    since: number
    answer: Promise<LastAnswer<Value>>
  }>()

  return ({
    key,
    read,
  }: {
    key: string
    read(): Promise<Value>
  }): Promise<LastAnswer<Value>> => {
    const last = (): LastAnswer<Value> => kept.get(key) ?? { failed: false }

    const ask = () => {
      const keep = ({ answer }: { answer: LastAnswer<Value> }) => {
        if (asking.get(key) === question) {
          asking.delete(key)
          kept.set(
            key,
            answer,
          )
        }

        return answer
      }

      const question = {
        since: performance.now(),
        answer: read().then(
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
      }
      asking.set(
        key,
        question,
      )

      return question
    }

    const open = asking.get(key)
    const isSlow = open !== undefined && performance.now() - open.since > SLOW_AFTER_MS
    const { answer: newest } = isSlow ? open : ask()

    return Promise.race([
      newest,
      sleep(NEWEST_WITHIN_MS).then(last),
    ])
  }
}
