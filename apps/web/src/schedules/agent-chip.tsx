import type { Schedule } from '#schedules/model.ts'
import type { Candidate, EffectiveDispatch } from '#accounts/dispatch-config.ts'
import { LEVELS, levelSetting, type LevelName } from '#accounts/levels.ts'
import { ICON_SIZE, Icon } from '#web-shared/icons.tsx'
import { ChipOptions, ChipPicker, type ChipOption } from '#web-shared/ui/chip-picker.tsx'
import { providerFor } from '#web-accounts/account-model-picker.tsx'
import { LevelBars } from '#web-accounts/level-bars.tsx'
import { shortModel } from '#web-accounts/model-chip.tsx'

type WorkerAction = Extract<Schedule['action'], { kind: 'worker' }>
export type AgentChoice = Pick<WorkerAction, 'level' | 'agent'>

const DEFAULT_CHOICE = 'default'
const levelKey = ({ level }: { level: string }) => `level:${level}`
const modelKey = ({
  harness,
  model,
}: Pick<Candidate, 'harness' | 'model'>) => `model:${harness}:${model ?? ''}`
const capitalized = ({ text }: { text: string }) => `${text.slice(
  0,
  1,
).toUpperCase()}${text.slice(1)}`

function ModelName({ candidate }: { candidate: Candidate }) {
  return (
    <span className="inline-flex flex-none! items-center gap-1 text-meta whitespace-nowrap text-muted">
      <Icon name={providerFor({ harness: candidate.harness }).icon} size={ICON_SIZE.badge} />
      {shortModel({ model: candidate.model })}
    </span>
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
  const models = new Map<string, Candidate>()

  for (const level of LEVELS) {
    for (const candidate of modelsOf({ level })) {
      models.set(
        modelKey(candidate),
        candidate,
      )
    }
  }

  const { agent } = choice

  if (agent) {
    models.set(
      modelKey(agent),
      {
        ...models.get(modelKey(agent)),
        ...agent,
      },
    )
  }

  const level = LEVELS.find(name => name === choice.level)
  const chosen = agent ? modelKey(agent) : levelKey({ level: choice.level ?? DEFAULT_CHOICE })
  const options: ChipOption[] = [
    ...choice.level || agent ? [] : [
      {
        value: levelKey({ level: DEFAULT_CHOICE }),
        label: 'Default',
        group: 'Level',
      },
    ],
    ...LEVELS.map(level => ({
      value: levelKey({ level }),
      label: capitalized({ text: level }),
      group: 'Level',
      mark: <LevelBars level={level} />,
      detail: modelsOf({ level }).map(candidate => (
        <ModelName key={modelKey(candidate)} candidate={candidate} />
      )),
    })),
    ...[...models].map(([
      value,
      candidate,
    ]) => ({
      value,
      label: shortModel({ model: candidate.model }),
      icon: providerFor({ harness: candidate.harness }).icon,
      group: 'Model',
    })),
  ]
  const [first] = level && !agent ? modelsOf({ level }) : []

  return (
    <ChipPicker
      label="Agent"
      text={agentText({ choice })}
      mark={<AgentMark choice={choice} />}
      detail={first && <ModelName candidate={first} />}
    >
      {({ close }) => (
        <ChipOptions
          label="Agent"
          options={options}
          chosen={[chosen]}
          choose={({ value }) => {
            const candidate = models.get(value)
            const level = LEVELS.find(name => levelKey({ level: name }) === value)

            if (candidate && value !== chosen) {
              const {
                harness,
                model,
                account,
              } = candidate
              change({
                choice: {
                  agent: {
                    harness,
                    ...model ? { model } : {},
                    ...account ? { account } : {},
                  },
                },
              })
            } else if (level) {
              change({ choice: { level } })
            }

            close()
          }}
        />
      )}
    </ChipPicker>
  )
}
