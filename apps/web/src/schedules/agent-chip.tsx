import type { Schedule } from '#schedules/model.ts'
import type { Candidate, EffectiveDispatch } from '#accounts/dispatch-config.ts'
import { LEVELS, levelSetting, type LevelName } from '#accounts/levels.ts'
import { ICON_SIZE, Icon } from '#web-shared/icons.tsx'
import { Chip } from '#web-shared/ui/chip.tsx'
import { ChipOptions, ChipPicker, type ChipOption } from '#web-shared/ui/chip-picker.tsx'
import { providerFor } from '#web-accounts/account-model-picker.tsx'
import { LevelBars } from '#web-accounts/level-bars.tsx'
import type { NameModel } from '#agents/model-name.ts'
import { useModelName } from '#web-accounts/model-names.ts'

type WorkerAction = Extract<Schedule['action'], { kind: 'worker' }>
export type AgentChoice = Pick<WorkerAction, 'level' | 'agent'>

const DEFAULT_CHOICE = 'default'
const modelKey = ({
  harness,
  model,
}: Pick<Candidate, 'harness' | 'model'>) => `${harness}:${model ?? ''}`
const capitalized = ({ text }: { text: string }) => `${text.slice(
  0,
  1,
).toUpperCase()}${text.slice(1)}`

function ModelName({ candidate }: { candidate: Candidate }) {
  const nameModel = useModelName()

  return (
    <Chip className="flex-none!" icon={providerFor({ harness: candidate.harness }).icon}>{nameModel({ model: candidate.model })}</Chip>
  )
}

const agentText = ({
  choice,
  nameModel,
}: {
  choice: AgentChoice
  nameModel: NameModel
}) => choice.agent
  ? nameModel({ model: choice.agent.model })
  : capitalized({ text: choice.level ?? DEFAULT_CHOICE })

function AgentMark({ choice }: { choice: AgentChoice }) {
  const level = LEVELS.find(name => name === choice.level)

  if (choice.agent) {
    const { icon } = providerFor({ harness: choice.agent.harness })

    return <Icon name={icon} size={ICON_SIZE.badge} />
  }

  return level ? <LevelBars level={level} /> : <Icon name="agent" size={ICON_SIZE.badge} />
}

export function AgentName({ choice }: { choice: AgentChoice }) {
  const nameModel = useModelName()
  const text = agentText({
    choice,
    nameModel,
  })

  return (
    <>
      <AgentMark choice={choice} />
      <span className="truncate">{text}</span>
    </>
  )
}

export function AgentChip({
  choice,
  effective,
  change,
}: {
  choice: AgentChoice
  effective?: EffectiveDispatch
  change({ choice }: { choice: AgentChoice }): void
}) {
  const nameModel = useModelName()
  const modelsOf = ({ level }: { level: LevelName }) => levelSetting({
    dispatch: effective?.dispatch ?? {},
    level,
  }).models
  const level = LEVELS.find(name => name === choice.level)
  const options: ChipOption[] = LEVELS.map(level => ({
    value: level,
    label: capitalized({ text: level }),
    mark: <LevelBars level={level} />,
    detail: modelsOf({ level }).map(candidate => (
      <ModelName key={modelKey(candidate)} candidate={candidate} />
    )),
  }))

  return (
    <ChipPicker
      label="Agent"
      text={agentText({
        choice,
        nameModel,
      })}
      mark={<AgentMark choice={choice} />}
    >
      {({ close }) => (
        <ChipOptions
          label="Agent"
          options={options}
          chosen={level && !choice.agent ? [level] : []}
          choose={({ value }) => {
            change({ choice: { level: value } })
            close()
          }}
        />
      )}
    </ChipPicker>
  )
}
