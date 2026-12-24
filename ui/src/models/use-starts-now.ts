import { useEffect, useState } from 'react'
import { canonical } from '#workers/dispatch-check.ts'
import type { DispatchDocument } from '#workers/dispatch-check.ts'
import { levelSetting } from '#workers/levels.ts'
import type { LevelNow } from '#workers/dispatch.ts'
import type { Command } from '#web-app/connection.ts'

const NOW_DELAY_MS = 600

interface Starts {
  levels?: LevelNow[]
  error?: string
}

// Until the edited levels are read again, each result stays with its model, so nothing jumps under the pointer.
function carriedOver({
  levels,
  before,
  after,
}: {
  levels: LevelNow[]
  before: DispatchDocument
  after: DispatchDocument
}): LevelNow[] {
  return levels.flatMap(now => {
    const earlier = levelSetting({
      dispatch: before,
      level: now.level,
    }).models.map(value => canonical({ value }))
    const places = levelSetting({
      dispatch: after,
      level: now.level,
    }).models.map(value => earlier.indexOf(canonical({ value })))
    const efforts = places.map(place => now.efforts[place])

    if (now.candidate === undefined) {
      return [
        {
          ...now,
          efforts,
        },
      ]
    }

    const candidate = places.indexOf(now.candidate)

    return candidate < 0 ? [] : [
      {
        ...now,
        candidate,
        efforts,
      },
    ]
  })
}

export function useStartsNow({
  command,
  document,
}: {
  command: Command
  document?: DispatchDocument
}): Starts | undefined {
  const key = document ? canonical({ value: document }) : ''
  const [
    found,
    setFound,
  ] = useState<Starts & {
    key: string
    document: DispatchDocument
  }>()

  useEffect(
    () => {
      if (!document) {
        return
      }

      let active = true
      const timer = setTimeout(
        () => {
          void command({
            name: 'rule',
            args: [
              'now',
              '--json',
              key,
            ],
          }).then(
            receipt => {
              if (active) {
                setFound({
                  key,
                  document,
                  levels: receipt.levels as LevelNow[],
                })
              }
            },
            (error: Error) => {
              if (active) {
                setFound({
                  key,
                  document,
                  error: error.message,
                })
              }
            },
          )
        },
        NOW_DELAY_MS,
      )

      return () => {
        active = false
        clearTimeout(timer)
      }
    },
    [
      command,
      key,
    ],
  )

  if (!found || !document || found.key === key) {
    return found
  }

  return {
    ...found,
    levels: found.levels && carriedOver({
      levels: found.levels,
      before: found.document,
      after: document,
    }),
  }
}
