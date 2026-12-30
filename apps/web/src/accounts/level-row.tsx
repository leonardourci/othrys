import type { Command } from '#web-connection/connection.ts'
import type { Candidate } from '#accounts/dispatch-config.ts'
import { LEVEL_DESCRIPTIONS, type LevelName } from '#accounts/levels.ts'
import type { LevelNow } from '#accounts/dispatch.ts'
import { hasIcon, ICON_SIZE, Icon } from '#web-shared/icons.tsx'
import { ChipList } from '#web-shared/ui/chip.tsx'
import { LEVEL_TEXT, LevelBars } from './level-bars.tsx'
import { AddModelChip, ModelChip } from './model-chip.tsx'
import { useModelName } from './model-names.ts'
import { indexOfChip, levelIn, type ChipPlace, type Levels } from './use-levels.ts'
import { DraggableChip } from './chip-drag.tsx'

const fittedEffort = ({
  now,
  index,
  effort,
  name,
}: {
  now?: LevelNow
  index: number
  effort: string
  name: string
}) => {
  const runs = now?.efforts[index]

  if (!runs || runs === effort) {
    return undefined
  }

  return {
    runs,
    note: now.notes.find(note => note.startsWith(`${name}:`)) ?? `Runs at ${runs}`,
  }
}

function Effort({ value }: { value: string }) {
  const icon = `effort-${value}`

  return (
    <span className="level-effort ml-1 inline-flex items-center gap-1 text-meta text-muted">
      {hasIcon({ name: icon }) && <Icon name={icon} size={ICON_SIZE.inline} />}
      <span className="sr-only">Effort: </span>
      {value}
    </span>
  )
}

export function LevelRow({
  level,
  levels,
  command,
  connected,
}: {
  level: LevelName
  levels: Levels
  command: Command
  connected: boolean
}) {
  const document = levels.document
  const nameModel = useModelName()

  if (!document) {
    return null
  }

  const {
    effort,
    models,
    defaults,
  } = levelIn({
    document,
    level,
  })
  const now = levels.now?.find(entry => entry.level === level)
  const nothingStarts = now && now.candidate === undefined && models.length > 0
  const replaceChip = ({
    chip,
    by,
  }: {
    chip: ChipPlace
    by: Candidate[]
  }) => void levels.editModels({
    level,
    edit: ({ models: current }) => current.toSpliced(
      indexOfChip({
        models: current,
        chip,
      }),
      1,
      ...by,
    ),
  })

  return (
    <div className="level-row flex flex-col gap-1.5" data-level={level}>
      <span className="inline-flex items-center gap-1.75">
        <LevelBars level={level} />
        <b className={`font-mono text-meta tracking-eyebrow uppercase ${LEVEL_TEXT[level]}`}>{level}</b>
        <Effort value={effort} />
      </span>
      <span className="level-description text-meta text-muted">{LEVEL_DESCRIPTIONS[level]}</span>
      <ChipList className="level-models" aria-label={`${level} models`}>
        {models.map((
          candidate,
          index,
        ) => {
          const name = nameModel({ model: candidate.model })
          const chip = {
            level,
            index,
            model: candidate,
            name,
          }
          const key = `${candidate.harness}:${candidate.model}:${candidate.account ?? ''}`

          return (
            <DraggableChip key={key} id={`${level}:${key}`} source={chip}>
              <ModelChip
                candidate={candidate}
                effective={levels.effective}
                command={command}
                connected={connected}
                effort={fittedEffort({
                  now,
                  index,
                  effort,
                  name,
                })}
                change={({ next }) => replaceChip({
                  chip,
                  by: [next],
                })}
                remove={{
                  label: `Remove ${name} from ${level}`,
                  run: () => replaceChip({
                    chip,
                    by: [],
                  }),
                }}
              />
            </DraggableChip>
          )
        })}
        {defaults && <span className="level-defaults text-meta text-muted">Othrys defaults</span>}
        <AddModelChip
          effective={levels.effective}
          command={command}
          connected={connected}
          label={`Add a model to ${level}`}
          add={({ candidate }) => void levels.editModels({
            level,
            edit: ({ models: current }) => [
              ...current,
              candidate,
            ],
          })}
        />
      </ChipList>
      {nothingStarts && <span className="level-blocked text-meta text-red">Can't start now: {now.reason}</span>}
    </div>
  )
}
