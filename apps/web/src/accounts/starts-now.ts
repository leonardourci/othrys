import { canonical, type DispatchDocument } from '#accounts/dispatch-check.ts'
import type { LevelNow } from '#accounts/dispatch.ts'
import { levelSetting } from '#accounts/levels.ts'

export const startsNow = ({
  levels,
  document,
}: {
  levels: LevelNow[]
  document: DispatchDocument
}): LevelNow[] => levels.flatMap(now => {
  const earlier = now.models.map(value => canonical({ value }))
  const places = levelSetting({
    dispatch: document,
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
