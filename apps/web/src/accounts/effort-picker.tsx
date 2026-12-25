import type { Command } from '#web-connection/connection.ts'
import type { Candidate, Harness } from '#workers/dispatch-config.ts'
import type { ModelOption } from '#workers/provider.ts'
import { useCachedList, useReceivedValue } from '#web-shared/cached-list.ts'
import { hasIcon, ICON_SIZE } from '#web-shared/icons.tsx'
import { PickerField } from '#web-agents/agent-picker.tsx'

type OfferedModels = Partial<Record<Harness, ModelOption[]>>

const modelsOrNone = ({
  command,
  harness,
}: {
  command: Command
  harness: Harness
}) => command({
  name: 'models',
  args: [harness],
}).then(
  ({ models }) => models as ModelOption[],
  () => undefined,
)

const QUIET_PICKER = 'inline-flex [&_.picker-field]:block [&_.picker-field>span]:hidden [&_.select]:relative [&_.select-menu]:absolute [&_.select-menu]:top-field-menu [&_.select-menu]:z-2 [&_.select>.button]:min-h-6 [&_.select>.button]:gap-1 [&_.select>.button]:border-0 [&_.select>.button]:bg-transparent [&_.select>.button]:px-1 [&_.select>.button]:py-0.5 [&_.select>.button]:text-meta [&_.select>.button]:text-muted'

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
  const names = harnesses.join(',')
  const key = `offered-models:${names}`
  const lists = useReceivedValue<OfferedModels>({ key }) ?? {}
  const someUnread = harnesses.some(harness => !lists[harness])
  useCachedList<OfferedModels>({
    key,
    connected: connected && names !== '',
    open: someUnread,
    fetch: async () => Object.fromEntries(await Promise.all(harnesses.map(async harness => [
      harness,
      await modelsOrNone({
        command,
        harness,
      }),
    ]))),
  })

  const offered = models.flatMap(model => offeredFor({
    model: model.model,
    options: lists[model.harness] ?? [],
  }))

  return [...new Set(offered)].sort((
    a,
    b,
  ) => rank({ effort: a }) - rank({ effort: b }))
}

export function HelperEffortPicker({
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
