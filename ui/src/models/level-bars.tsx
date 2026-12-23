import type { Card } from '#tasks/model.ts'
import { isLevel, LEVELS, type LevelName } from '#workers/levels.ts'

// Each level has its own color from the theme; the count of filled bars and the name carry the same meaning without it.
export const LEVEL_TEXT: Record<LevelName, string> = {
  simple: 'text-muted',
  medium: 'text-blue',
  hard: 'text-gold',
  premium: 'text-coral',
}

const BAR_COUNT = 4
const BAR_WIDTH = 3
const BAR_GAP = 1
const HEIGHT = 12

const levelNumber = ({ level }: { level: LevelName }) => LEVELS.indexOf(level) + 1

export function LevelBars({
  level,
  plain = false,
}: {
  level: LevelName
  // On a surface that keeps its own colors, such as a tooltip, the bars take the text color.
  plain?: boolean
}) {
  const filled = levelNumber({ level })
  const width = BAR_COUNT * BAR_WIDTH + (BAR_COUNT - 1) * BAR_GAP
  const bars = Array.from(
    { length: BAR_COUNT },
    (
      _,
      index,
    ) => index + 1,
  )

  return (
    <svg
      className={`level-bars shrink-0 ${plain ? '' : LEVEL_TEXT[level]}`}
      width={width}
      height={HEIGHT}
      viewBox={`0 0 ${width} ${HEIGHT}`}
      role="img"
      aria-label={`Level ${level}, ${filled} of ${BAR_COUNT}`}
      data-level={level}
    >
      {bars.map(bar => (
        <rect
          key={bar}
          className={bar <= filled ? 'fill-current' : 'fill-current opacity-25'}
          x={(bar - 1) * (BAR_WIDTH + BAR_GAP)}
          y={HEIGHT - HEIGHT * bar / BAR_COUNT}
          width={BAR_WIDTH}
          height={HEIGHT * bar / BAR_COUNT}
          rx={1}
        />
      ))}
    </svg>
  )
}

// The level a task's worker was started at; none when it was started with a named model.
export const cardLevel = ({ card }: { card: Pick<Card, 'launch'> }): LevelName | undefined => {
  const level = card.launch?.record?.level

  return isLevel({ name: level }) ? level as LevelName : undefined
}
