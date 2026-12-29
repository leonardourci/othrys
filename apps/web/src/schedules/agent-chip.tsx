import type { Schedule } from '#schedules/model.ts'
import type { Candidate, EffectiveDispatch } from '#accounts/dispatch-config.ts'
import { LEVELS, levelSetting, type LevelName } from '#accounts/levels.ts'
import { ICON_SIZE, Icon } from '#web-shared/icons.tsx'
import { Chip } from '#web-shared/ui/chip.tsx'
import { ChipOptions, ChipPicker, type ChipOption } from '#web-shared/ui/chip-picker.tsx'
import { providerFor } from '#web-accounts/account-model-picker.tsx'
import { LevelBars } from '#web-accounts/level-bars.tsx'
import { shortModel } from '#web-accounts/model-chip.tsx'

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

function FirstModel({ candidate }: { candidate: Candidate }) {
  return (
    <span className="inline-flex flex-none items-center gap-1 text-muted">
      <Icon name={providerFor({ harness: candidate.harness }).icon} size={ICON_SIZE.badge} />
      {shortModel({ model: candidate.model })}
    </span>
  )
}

function ModelName({ candidate }: { candidate: Candidate }) {
  return (
    <Chip className="flex-none!" icon={providerFor({ harness: candidate.harness }).icon}>{shortModel({ model: candidate.model })}</Chip>
  )
}

const agentText = ({ choice }: { choice: AgentChoice }) => choice.agent
  ? shortModel({ model: choice.agent.model })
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
  return (
    <>
      <AgentMark choice={choice} />
      <span className="truncate">{agentText({ choice })}</span>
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
  const [first] = level && !choice.agent ? modelsOf({ level }) : []

  return (
    <ChipPicker
      label="Agent"
      text={agentText({ choice })}
      mark={<AgentMark choice={choice} />}
      detail={first && <FirstModel candidate={first} />}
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
