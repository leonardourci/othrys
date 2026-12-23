import { useEffect, useState } from 'react'
import type { Command } from '#web-app/connection.ts'
import type { Candidate, Harness } from '#workers/dispatch-config.ts'
import type { ModelOption } from '#workers/provider.ts'
import { LEVELS, type LevelName } from '#workers/levels.ts'
import type { HelperSetting, Settings } from '#settings/model.ts'
import { ICON_SIZE } from '#web-shared/icons.tsx'
import { Button } from '#web-shared/ui/controls.tsx'
import { IconButton } from '#web-shared/ui/icon-button.tsx'
import { AccountAddRow } from './account-add-row.tsx'
import { AccountRow } from './account-row.tsx'
import { AccountStatus } from './account-status.tsx'
import { useAccountWrites } from './account-writes.ts'
import { SignInCommand } from '#web-usage/sign-in.tsx'
import { ChipDragArea, DraggableChip, DropLevel, type ChipSource, type ChipTarget } from './chip-drag.tsx'
import { HelperRow } from './helper-row.tsx'
import { LevelRow } from './level-row.tsx'
import { shortModel } from './model-chip.tsx'
import { useAccountReadings } from './use-account-readings.ts'
import { levelIn, useLevels, type Levels } from './use-levels.ts'

interface AccountDrop {
  level: LevelName
  account: string
  harness: Harness
}

// Moving a model chip to another level, or to another place in its own level.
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
        // A chip moved later in its own level lands one place earlier once it leaves its old place.
        const shift = target.index !== undefined && target.index > index ? 1 : 0
        const landing = target.index === undefined ? rest.length : target.index - shift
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

  void levels.editModels({
    level: target.level,
    edit: ({ models }) => {
      const next = [...models]
      next.splice(
        target.index ?? next.length,
        0,
        moved,
      )

      return next
    },
  })
  void levels.editModels({
    level: from,
    edit: ({ models }) => models.filter((
      _,
      at,
    ) => at !== index),
  })
}

// An account dropped on a level asks only which of its models to add.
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

  return (
    <div className="account-drop col-span-full flex flex-col gap-0.5 rounded-control border border-line bg-surface p-1.5 shadow-menu" role="group" aria-label={`Which model on ${drop.account}?`}>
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

function AccountsGroup({
  command,
  notify,
  addProvider,
}: {
  command: Command
  notify({ text }: { text: string }): void
  addProvider?: Harness
}) {
  const writes = useAccountWrites({ command })
  const readings = useAccountReadings({ command })
  const [
    adding,
    setAdding,
  ] = useState(addProvider !== undefined)

  return (
    <section className="models-accounts flex flex-col px-5 pt-3 pb-2 max-phone:px-3.5" aria-label="Accounts">
      <span className="flex items-center justify-between">
        <h3 className="eyebrow">Accounts</h3>
        {!adding && (
          <IconButton
            className="add-account"
            size="small"
            icon="plus"
            iconSize={ICON_SIZE.inline}
            label="Add account"
            disabled={!writes.ready}
            onClick={() => setAdding(true)}
          />
        )}
      </span>
      {readings.error && <p className="text-ui text-red" role="alert">{readings.error}</p>}
      {!readings.accounts && !readings.error && <p className="text-ui text-muted">Reading accounts…</p>}
      <ul className="flex flex-col">
        {readings.accounts?.map(account => (
          <AccountRow
            key={account.name}
            name={account.name}
            fields={{
              provider: account.provider,
              label: account.label,
              folder: account.folder,
            }}
            writes={writes}
            status={<AccountStatus account={account} />}
            notify={notify}
            nameChip={({ chip }) => (
              <DraggableChip
                id={`account:${account.name}`}
                source={{
                  kind: 'account',
                  name: account.name,
                }}
              >{chip}
              </DraggableChip>
            )}
          >
            {account.state === 'signed-out' && <SignInCommand command={account.signIn} />}
          </AccountRow>
        ))}
      </ul>
      {adding && (
        <AccountAddRow
          command={command}
          initialProvider={addProvider}
          save={({ account }) => writes.save({
            key: `${account.provider}:${crypto.randomUUID()}`,
            account,
          })}
          close={() => setAdding(false)}
        />
      )}
    </section>
  )
}

export function ModelsSettings({
  command,
  connected,
  settings,
  save,
  notify,
  addProvider,
}: {
  command: Command
  connected: boolean
  settings: Settings
  save({ patch }: { patch: Record<string, unknown> }): Promise<boolean>
  notify({ text }: { text: string }): void
  addProvider?: Harness
}) {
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

    if (harness && harness !== 'agent') {
      setAccountDrop({
        level: target.level,
        account: source.name,
        harness,
      })
    }
  }

  return (
    <ChipDragArea drop={drop}>
      <div className="models-settings flex flex-col">
        <AccountsGroup command={command} notify={notify} addProvider={addProvider} />
        <section className="models-levels flex flex-col gap-2.5 border-t border-line px-5 pt-3 pb-4 max-phone:px-3.5" aria-label="Dispatch levels">
          <span className="flex flex-col">
            <h3 className="eyebrow">Dispatch levels</h3>
            <span className="text-meta text-muted">Titan picks a level for each task, and the first model that can start does the work.</span>
          </span>
          {levels.nowError && <p className="text-meta text-red" role="status">{levels.nowError}</p>}
          {[...LEVELS].reverse().map(level => (
            <DropLevel key={level} level={level}>
              <div className="rounded-card border border-line px-3 py-2.5">
                <LevelRow
                  level={level}
                  levels={levels}
                  command={command}
                  connected={connected}
                  draggable
                >
                  {accountDrop?.level === level && (
                    <AccountDropMenu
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
        <section className="models-helper border-t border-line px-5 py-3 max-phone:px-3.5" aria-label="Routine helper">
          <HelperRow
            helper={settings.helper}
            effective={levels.effective}
            command={command}
            connected={connected}
            save={({ helper }: { helper: HelperSetting }) => void save({ patch: { helper } })}
          />
        </section>
      </div>
    </ChipDragArea>
  )
}
