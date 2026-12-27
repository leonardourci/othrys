import { useLayoutEffect, useRef, useState } from 'react'
import type { Command } from '#web-connection/connection.ts'
import { accountLabel } from '#accounts/account-choice.ts'
import type { Candidate, Harness } from '#accounts/dispatch-config.ts'
import { LEVELS, type LevelName } from '#accounts/levels.ts'
import { ICON_SIZE } from '#web-shared/icons.tsx'
import { Button } from '#web-shared/ui/controls.tsx'
import { IconButton } from '#web-shared/ui/icon-button.tsx'
import { useModels } from '#web-agents/agent-picker.tsx'
import { AccountsSection, type AccountsSectionProps } from './accounts-section.tsx'
import { ChipDragArea, DropLevel, type ChipSource, type ChipTarget } from './chip-drag.tsx'
import { LevelRow } from './level-row.tsx'
import { shortModel } from './model-chip.tsx'
import { useFreshReadings } from './use-account-readings.ts'
import { sameEntry, useLevels } from './use-levels.ts'

interface AccountDrop {
  level: LevelName
  account: string
  harness: Harness
}

function AccountDropMenu({
  drop,
  accountName,
  command,
  add,
  close,
}: {
  drop: AccountDrop
  accountName: string
  command: Command
  add({ candidate }: { candidate: Candidate }): void
  close(): void
}) {
  const list = useModels({
    harness: drop.harness,
    account: drop.account,
    command,
    connected: true,
  })
  const models = list.models ?? (list.error ? [] : undefined)
  const menu = useRef<HTMLDivElement>(null)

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
      aria-label={`Which model on ${accountName}?`}
    >
      <span className="flex items-center justify-between px-1.75 pt-1">
        <span className="eyebrow">Which model on {accountName}?</span>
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
      const isOnItself = target.level === source.level && target.before && sameEntry({
        a: target.before,
        b: source.model,
      })

      if (!isOnItself) {
        void levels.moveModel({
          chip: source,
          to: target.level,
          before: target.before,
        })
      }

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
      <AccountsSection {...accounts} connected={connected} />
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
                    accountName={accountLabel({
                      name: accountDrop.account,
                      account: levels.effective?.accounts[accountDrop.account],
                    })}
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
