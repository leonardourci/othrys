import { useState, type ReactNode } from 'react'
import type { Command } from '#web-app/connection.ts'
import type { Candidate, EffectiveDispatch } from '#workers/dispatch-config.ts'
import { LEVEL_DESCRIPTIONS, LEVELS, type LevelName } from '#workers/levels.ts'
import type { LevelNow } from '#workers/dispatch.ts'
import { ICON_SIZE, Icon } from '#web-shared/icons.tsx'
import { Button } from '#web-shared/ui/controls.tsx'
import { AccountModelPicker } from '#web-workers/account-model-picker.tsx'
import { LEVEL_TEXT, LevelBars } from './level-bars.tsx'
import { LevelEffortPicker } from './effort-picker.tsx'
import { ModelChip, type ChipActions } from './model-chip.tsx'
import { levelIn, type Levels } from './use-levels.ts'
import { runOrder } from './run-order.ts'
import { DraggableChip } from './chip-drag.tsx'

interface Pair {
  a: Candidate
  b: Candidate
}

const sameModel = ({
  a,
  b,
}: Pair) => a.harness === b.harness && a.model === b.model

const sameEntry = ({
  a,
  b,
}: Pair) => sameModel({
  a,
  b,
}) && (a.account ?? '') === (b.account ?? '')

// A level's model line holds only what dispatch reads: harness, model and an optional account.
const modelLine = ({ candidate }: { candidate: Candidate }): Candidate => ({
  harness: candidate.harness,
  ...candidate.model ? { model: candidate.model } : {},
  ...candidate.account ? { account: candidate.account } : {},
})

function chipActions({
  levels,
  level,
  index,
}: {
  levels: Levels
  level: LevelName
  index: number
}): ChipActions {
  type Change = ({ models }: { models: Candidate[] }) => Candidate[]
  const edit = ({ change }: { change: Change }) => void levels.editModels({
    level,
    edit: change,
  })

  return {
    setAccount: ({ account }) => edit({
      change: ({ models }) => models.map((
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
      change: ({ models }) => {
        const next = [...models]
        const [moved] = next.splice(
          index,
          1,
        )
        next.splice(
          index + by,
          0,
          moved,
        )

        return next
      },
    }),
    remove: () => edit({
      change: ({ models }) => models.filter((
        _,
        at,
      ) => at !== index),
    }),
    toggleLevel: ({ level: other }) => {
      const document = levels.document

      if (!document) {
        return
      }

      const candidate = levelIn({
        document,
        level,
      }).models[index]

      if (other === level) {
        edit({
          change: ({ models }) => models.filter((
            _,
            at,
          ) => at !== index),
        })

        return
      }

      void levels.editModels({
        level: other,
        edit: ({ models }) => models.some(model => sameModel({
          a: model,
          b: candidate,
        }))
          ? models.filter(model => !sameModel({
            a: model,
            b: candidate,
          }))
          : [
            ...models,
            modelLine({ candidate }),
          ],
      })
    },
  }
}

// The effort a model really runs with, when its level's effort is one it lacks.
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

function Description({ level }: { level: LevelName }) {
  const [
    open,
    setOpen,
  ] = useState(false)

  return (
    <Button
      className={`level-description min-h-0 justify-start p-0 text-left text-meta font-normal text-muted normal-case enabled:hover:text-ink ${open ? '' : 'line-clamp-2'}`}
      aria-expanded={open}
      onClick={() => setOpen(value => !value)}
    >{LEVEL_DESCRIPTIONS[level]}
    </Button>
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
    <span className="add-model-chip inline-flex rounded-full border border-line bg-raised [&_.button]:min-h-6 [&_.button]:rounded-full [&_.button]:px-1.75 [&_.button]:py-0.5">
      <AccountModelPicker
        label={label}
        modelLabel="Model"
        agent={{ harness: 'claude' }}
        effective={effective}
        command={command}
        connected={connected}
        trigger={<Icon name="plus" size={ICON_SIZE.badge} />}
        change={({ next }) => add({ candidate: modelLine({ candidate: next }) })}
      />
    </span>
  )
}

export function LevelRow({
  level,
  levels,
  command,
  connected,
  draggable = false,
  children,
}: {
  level: LevelName
  levels: Levels
  command: Command
  connected: boolean
  // Settings drags chips with a mouse; the usage window moves models from their menus.
  draggable?: boolean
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
    <div className="level-row grid grid-cols-level gap-x-3 gap-y-1.5 max-phone:grid-cols-1" data-level={level}>
      <span className="flex flex-col items-start gap-0.5 max-phone:flex-row max-phone:items-center max-phone:gap-2.5">
        <span className="inline-flex items-center gap-1.75">
          <LevelBars level={level} />
          <b className={`font-mono text-meta tracking-eyebrow uppercase ${LEVEL_TEXT[level]}`}>{level}</b>
        </span>
        <LevelEffortPicker
          command={command}
          connected={connected}
          label={`Effort for every ${level} model`}
          effort={effort}
          models={models}
          change={({ effort: next }) => void levels.setEffort({
            level,
            effort: next,
          })}
        />
      </span>
      <Description level={level} />
      <span className="level-models col-span-full flex flex-wrap items-center gap-1.5" aria-label={`${level} models`}>
        {models.map((
          candidate,
          index,
        ) => (
          <DraggableChip
            key={`${candidate.harness}:${candidate.model}:${candidate.account ?? ''}`}
            id={`model:${level}:${index}`}
            source={{
              kind: 'model',
              level,
              index,
            }}
            target={{
              level,
              index,
            }}
            disabled={!draggable}
          >
            <ModelChip
              candidate={candidate}
              order={runOrder({
                effective: levels.effective,
                candidate,
              })}
              effective={levels.effective}
              startsNow={now?.candidate === index}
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
                level,
                index,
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
      </span>
      {nothingStarts && <span className="level-blocked col-span-full text-meta text-red">Can't start now: {now.reason}</span>}
      {children}
    </div>
  )
}
