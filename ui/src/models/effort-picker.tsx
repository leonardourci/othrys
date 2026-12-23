import { useEffect, useState } from 'react'
import type { Command } from '#web-app/connection.ts'
import type { Candidate, Harness } from '#workers/dispatch-config.ts'
import type { ModelOption } from '#workers/provider.ts'
import { hasIcon, ICON_SIZE } from '#web-shared/icons.tsx'
import { PickerField } from '#web-workers/agent-picker.tsx'

// The composer's compact look: the value and its icon, the label kept for screen readers only.
const QUIET_PICKER = 'level-effort inline-flex [&_.picker-field]:block [&_.picker-field>span]:hidden [&_.select]:relative [&_.select-menu]:absolute [&_.select-menu]:top-field-menu [&_.select-menu]:z-2 [&_.select>.button]:min-h-6 [&_.select>.button]:gap-1 [&_.select>.button]:border-0 [&_.select>.button]:bg-transparent [&_.select>.button]:px-1 [&_.select>.button]:py-0.5 [&_.select>.button]:text-meta [&_.select>.button]:text-muted'

// The order efforts read in, lowest first; an effort a harness adds later goes at the end.
const EFFORT_ORDER = [
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
]

const rank = ({ effort }: { effort: string }) => {
  const found = EFFORT_ORDER.indexOf(effort)

  return found === -1 ? EFFORT_ORDER.length : found
}

const offeredFor = ({
  model,
  options,
}: {
  model?: string
  options: ModelOption[]
}) => {
  const found = options.find(option => option.value === model || option.resolvedModel === model)

  return found?.efforts ?? []
}

// Every effort at least one of the level's models takes, read from each harness's model list.
function useOfferedEfforts({
  command,
  connected,
  models,
}: {
  command: Command
  connected: boolean
  models: Candidate[]
}) {
  const harnesses = [...new Set(models.map(model => model.harness))]
  const key = harnesses.join(',')
  const [
    lists,
    setLists,
  ] = useState<Partial<Record<Harness, ModelOption[]>>>({})

  useEffect(
    () => {
      if (!connected || !key) {
        return
      }

      let active = true

      for (const harness of key.split(',') as Harness[]) {
        void command({
          name: 'models',
          args: [harness],
        }).then(
          receipt => {
            if (active) {
              setLists(current => ({
                ...current,
                [harness]: receipt.models as ModelOption[],
              }))
            }
          },
          // A harness whose list can't be read only offers fewer efforts; the level keeps its own.
          () => {},
        )
      }

      return () => {
        active = false
      }
    },
    [
      command,
      connected,
      key,
    ],
  )

  const offered = models.flatMap(model => offeredFor({
    model: model.model,
    options: lists[model.harness] ?? [],
  }))

  return [...new Set(offered)].sort((
    a,
    b,
  ) => rank({ effort: a }) - rank({ effort: b }))
}

export function LevelEffortPicker({
  command,
  connected,
  label,
  effort,
  models,
  change,
}: {
  command: Command
  connected: boolean
  label: string
  effort: string
  models: Candidate[]
  change({ effort }: { effort: string }): void
}) {
  const offered = useOfferedEfforts({
    command,
    connected,
    models,
  })
  const values = offered.includes(effort) ? offered : [
    ...offered,
    effort,
  ]
  const options = values.map(value => {
    const icon = `effort-${value}`

    return {
      value,
      label: value,
      ...hasIcon({ name: icon }) ? { icon } : {},
    }
  })

  return (
    <span className={QUIET_PICKER}>
      <PickerField
        label={label}
        value={effort}
        options={options}
        iconSize={ICON_SIZE.inline}
        onChange={({ value }) => {
          if (value !== effort) {
            change({ effort: value })
          }
        }}
      />
    </span>
  )
}
