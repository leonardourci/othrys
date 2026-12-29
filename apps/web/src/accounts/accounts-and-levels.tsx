import { LEVELS } from '#accounts/levels.ts'
import { AccountsSection, type AccountsSectionProps } from './accounts-section.tsx'
import { ChipDragArea, DropLevel } from './chip-drag.tsx'
import { LevelRow } from './level-row.tsx'
import { useFreshReadings } from './use-account-readings.ts'
import { useLevels } from './use-levels.ts'

export function AccountsAndLevels({
  connected,
  ...accounts
}: AccountsSectionProps & { connected: boolean }) {
  const {
    command,
    notify,
    sectionClass = '',
  } = accounts
  useFreshReadings({
    command,
    connected,
  })
  const levels = useLevels({
    command,
    notify,
  })

  return (
    <ChipDragArea
      drop={({
        chip,
        to,
      }) => {
        if (to !== chip.level) {
          void levels.moveModel({
            chip,
            to,
          })
        }
      }}
    >
      <AccountsSection {...accounts} connected={connected} />
      <section className={`flex flex-col gap-2.5 ${sectionClass}`} aria-label="Dispatch levels">
        <span className="flex flex-col">
          <h3 className="eyebrow">Dispatch levels</h3>
          <span className="text-meta text-muted">Titan picks a level for each task. Among its models, the one with the most quota left does the work.</span>
        </span>
        {levels.document && [...LEVELS].reverse().map(level => (
          <DropLevel key={level} level={level}>
            <div className="rounded-card border border-line px-3 py-2.5">
              <LevelRow
                level={level}
                levels={levels}
                command={command}
                connected={connected}
              />
            </div>
          </DropLevel>
        ))}
      </section>
    </ChipDragArea>
  )
}
