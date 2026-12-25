import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { Command } from '#web-connection/connection.ts'
import type { Candidate, Harness } from '#workers/dispatch-config.ts'
import type { ModelOption } from '#workers/provider.ts'
import { LEVELS, type LevelName } from '#workers/levels.ts'
import { ICON_SIZE } from '#web-shared/icons.tsx'
import { Button } from '#web-shared/ui/controls.tsx'
import { IconButton } from '#web-shared/ui/icon-button.tsx'
import { AccountsSection, type AccountsSectionProps } from './accounts-section.tsx'
import { ChipDragArea, DropLevel, type ChipSource, type ChipTarget } from './chip-drag.tsx'
import { LevelRow } from './level-row.tsx'
import { shortModel } from './model-chip.tsx'
import { useFreshReadings } from './use-account-readings.ts'
import { levelIn, useLevels, type Levels } from './use-levels.ts'

interface AccountDrop {
  level: LevelName
  account: string
  harness: Harness
}

const moveModel = ({
  levels,
  from,
  index,
  target,
}: {
  levels: Levels
  from: LevelName
  index: number
  target: ChipTarget
}) => {
  const document = levels.document

  if (!document) {
    return
  }

  const moved = levelIn({
    document,
    level: from,
  }).models[index]

  if (!moved) {
    return
  }

  if (target.level === from) {
    void levels.editModels({
      level: from,
      edit: ({ models }) => {
        const rest = models.filter((
          _,
          at,
        ) => at !== index)
        const removedBeforeTarget = target.index !== undefined && target.index > index ? 1 : 0
        const before = target.index ?? rest.length + removedBeforeTarget
        const landing = before - removedBeforeTarget
        rest.splice(
          landing,
          0,
          moved,
        )

        return rest
      },
    })

    return
  }

  void levels.moveModel({
    from,
    index,
    to: target.level,
    before: target.index,
  })
}

function AccountDropMenu({
  drop,
  command,
  add,
  close,
}: {
  drop: AccountDrop
  command: Command
  add({ candidate }: { candidate: Candidate }): void
  close(): void
}) {
  const [
    models,
    setModels,
  ] = useState<ModelOption[]>()
  const menu = useRef<HTMLDivElement>(null)

  useEffect(
    () => {
      let active = true

      command({
        name: 'models',
        args: [
          drop.harness,
          drop.account,
        ],
      }).then(
        receipt => {
          if (active) {
            setModels(receipt.models as ModelOption[])
          }
        },
        () => {
          if (active) {
            setModels([])
          }
        },
      )

      return () => {
        active = false
      }
    },
    [
      command,
      drop,
    ],
  )

  useLayoutEffect(
    () => {
      menu.current?.scrollIntoView({ block: 'nearest' })
    },
    [models],
  )

  return (
    <div
      ref={menu}
      className="account-drop flex flex-col gap-0.5 rounded-control border border-line bg-surface p-1.5 shadow-menu"
      role="group"
      aria-label={`Which model on ${drop.account}?`}
    >
      <span className="flex items-center justify-between px-1.75 pt-1">
        <span className="eyebrow">Which model on {drop.account}?</span>
        <IconButton
          size="small"
          icon="close"
          iconSize={ICON_SIZE.inline}
          label="Cancel"
          onClick={close}
        />
      </span>
      {!models && <span className="px-1.75 py-1 text-meta text-muted">Reading models…</span>}
      {models?.length === 0 && <span className="px-1.75 py-1 text-meta text-muted">No models to read for this account.</span>}
      {models?.map(model => (
        <Button
          key={model.value}
          variant="menu-choice"
          onClick={() => {
            add({
              candidate: {
                harness: drop.harness,
                model: model.value,
                account: drop.account,
              },
            })
            close()
          }}
        ><span className="font-mono">{shortModel({ model: model.value })}</span>
        </Button>
      ))}
    </div>
  )
}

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
  const [
    accountDrop,
    setAccountDrop,
  ] = useState<AccountDrop>()

  const drop = ({
    source,
    target,
  }: {
    source: ChipSource
    target: ChipTarget
  }) => {
    if (source.kind === 'model') {
      moveModel({
        levels,
        from: source.level,
        index: source.index,
        target,
      })

      return
    }

    const harness = levels.effective?.accounts[source.name]?.provider

    if (harness) {
      setAccountDrop({
        level: target.level,
        account: source.name,
        harness,
      })
    }
  }

  return (
    <ChipDragArea drop={drop}>
      <AccountsSection {...accounts} />
      <section className={`flex flex-col gap-2.5 ${sectionClass}`} aria-label="Dispatch levels">
        <span className="flex flex-col">
          <h3 className="eyebrow">Dispatch levels</h3>
          <span className="text-meta text-muted">Titan picks a level for each task, and the first model that can start does the work.</span>
        </span>
        {levels.document && [...LEVELS].reverse().map(level => (
          <DropLevel key={level} level={level}>
            <div className="rounded-card border border-line px-3 py-2.5">
              <LevelRow
                level={level}
                levels={levels}
                command={command}
                connected={connected}
              >
                {accountDrop?.level === level && (
                  <AccountDropMenu
                    key={accountDrop.account}
                    drop={accountDrop}
                    command={command}
                    close={() => setAccountDrop(undefined)}
                    add={({ candidate }) => void levels.editModels({
                      level,
                      edit: ({ models }) => [
                        ...models,
                        candidate,
                      ],
                    })}
                  />
                )}
              </LevelRow>
            </div>
          </DropLevel>
        ))}
      </section>
    </ChipDragArea>
  )
}
