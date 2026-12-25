import type { ReactNode } from 'react'
import type { Command } from '#web-connection/connection.ts'
import type { Candidate, EffectiveDispatch } from '#accounts/dispatch-config.ts'
import { LEVEL_DESCRIPTIONS, LEVELS, type LevelName } from '#accounts/levels.ts'
import type { LevelNow } from '#accounts/dispatch.ts'
import { hasIcon, ICON_SIZE, Icon } from '#web-shared/icons.tsx'
import { AddChip, ChipList } from '#web-shared/ui/chip.tsx'
import { SelectionMenu } from './account-model-picker.tsx'
import { ModelPicker } from './model-menu.tsx'
import { LEVEL_TEXT, LevelBars } from './level-bars.tsx'
import { ModelChip, type ChipActions } from './model-chip.tsx'
import { indexOfChip, levelIn, sameEntry, sameModel, type ChipPlace, type Levels } from './use-levels.ts'
import { runOrder } from './run-order.ts'
import { DraggableChip } from './chip-drag.tsx'

const modelLine = ({ candidate }: { candidate: Candidate }): Candidate => ({
  harness: candidate.harness,
  ...candidate.model ? { model: candidate.model } : {},
  ...candidate.account ? { account: candidate.account } : {},
})

function chipActions({
  levels,
  chip,
}: {
  levels: Levels
  chip: ChipPlace
}): ChipActions {
  type Change = ({
    models,
    index,
  }: {
    models: Candidate[]
    index: number
  }) => Candidate[]
  const edit = ({ change }: { change: Change }) => void levels.editModels({
    level: chip.level,
    edit: ({ models }) => change({
      models,
      index: indexOfChip({
        models,
        chip,
      }),
    }),
  })
  const remove = () => edit({
    change: ({
      models,
      index,
    }) => models.filter((
      _,
      at,
    ) => at !== index),
  })

  return {
    setAccount: ({ account }) => edit({
      change: ({
        models,
        index,
      }) => models.map((
        model,
        at,
      ) => at === index ? modelLine({
        candidate: {
          ...model,
          account,
        },
      }) : model),
    }),
    move: ({ by }) => edit({
      change: ({
        models,
        index,
      }) => {
        const next = [...models]
        const [moved] = next.splice(
          index,
          1,
        )
        next.splice(
          Math.max(
            0,
            index + by,
          ),
          0,
          moved,
        )

        return next
      },
    }),
    remove,
    toggleLevel: ({ level: other }) => {
      if (other === chip.level) {
        remove()

        return
      }

      const { document } = levels

      if (!document) {
        return
      }

      const isListed = ({ models }: { models: Candidate[] }) => models.some(model => sameModel({
        a: model,
        b: chip.model,
      }))
      const takesOut = isListed(levelIn({
        document,
        level: other,
      }))

      void levels.editModels({
        level: other,
        edit: ({ models }) => {
          if (takesOut) {
            return models.filter(model => !sameModel({
              a: model,
              b: chip.model,
            }))
          }

          return isListed({ models }) ? models : [
            ...models,
            modelLine({ candidate: chip.model }),
          ]
        },
      })
    },
  }
}

const fittedEffort = ({
  now,
  index,
  effort,
  candidate,
}: {
  now?: LevelNow
  index: number
  effort: string
  candidate: Candidate
}) => {
  const runs = now?.efforts[index]

  if (!runs || runs === effort) {
    return undefined
  }

  return {
    runs,
    note: now.notes.find(note => note.startsWith(`${candidate.model}:`)) ?? `Runs at ${runs}`,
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

export function AddModelChip({
  effective,
  command,
  connected,
  label,
  add,
}: {
  effective?: EffectiveDispatch
  command: Command
  connected: boolean
  label: string
  add({ candidate }: { candidate: Candidate }): void
}) {
  if (!effective) {
    return null
  }

  return (
    <ModelPicker as={AddChip} label={label} className="add-model-chip flex">
      {({ close }) => (
        <SelectionMenu
          agent={{ harness: 'claude' }}
          effective={effective}
          command={command}
          connected={connected}
          change={({ next }) => add({ candidate: modelLine({ candidate: next }) })}
          close={close}
        />
      )}
    </ModelPicker>
  )
}

export function LevelRow({
  level,
  levels,
  command,
  connected,
  children,
}: {
  level: LevelName
  levels: Levels
  command: Command
  connected: boolean
  children?: ReactNode
}) {
  const document = levels.document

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
  const inLevels = ({ candidate }: { candidate: Candidate }) => LEVELS.filter(other => levelIn({
    document,
    level: other,
  }).models.some(model => sameModel({
    a: model,
    b: candidate,
  })))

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
        ) => (
          <DraggableChip
            key={`${candidate.harness}:${candidate.model}:${candidate.account ?? ''}`}
            id={`model:${level}:${candidate.harness}:${candidate.model}:${candidate.account ?? ''}`}
            source={{
              kind: 'model',
              level,
              index,
              model: candidate,
            }}
            target={{
              level,
              before: candidate,
            }}
          >
            <ModelChip
              candidate={candidate}
              order={runOrder({
                effective: levels.effective,
                candidate,
              })}
              effective={levels.effective}
              startsNow={now?.candidate === index}
              startsOn={now?.candidate === index ? now.account : undefined}
              effort={fittedEffort({
                now,
                index,
                effort,
                candidate,
              })}
              inLevels={inLevels({ candidate })}
              first={index === 0}
              last={index === models.length - 1}
              actions={chipActions({
                levels,
                chip: {
                  level,
                  index,
                  model: candidate,
                },
              })}
            />
          </DraggableChip>
        ))}
        {defaults && <span className="level-defaults text-meta text-muted">Othrys defaults</span>}
        <AddModelChip
          effective={levels.effective}
          command={command}
          connected={connected}
          label={`Add a model to ${level}`}
          add={({ candidate }) => void levels.editModels({
            level,
            edit: ({ models: current }) => current.some(model => sameEntry({
              a: model,
              b: candidate,
            })) ? current : [
                ...current,
                candidate,
              ],
          })}
        />
      </ChipList>
      {nothingStarts && <span className="level-blocked text-meta text-red">Can't start now: {now.reason}</span>}
      {children}
    </div>
  )
}
