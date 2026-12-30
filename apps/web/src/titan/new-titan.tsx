import { useDisclosure } from '#web-shared/ui/disclosure.ts'
import { useState } from 'react'
import type { TitanSummary } from '#connection/server-titans.ts'
import { pickName } from '#titan/titan-names.ts'
import type { Command, useTitan } from '#web-connection/connection.ts'
import { ICON_SIZE, Icon } from '#web-shared/icons.tsx'
import { AddChip, Chip } from '#web-shared/ui/chip.tsx'
import { Button } from '#web-shared/ui/controls.tsx'
import { NameChips } from '#web-shared/ui/name-chips.tsx'
import { Popover } from '#web-shared/ui/popover.tsx'
import { useTitanDispatch } from '#web-accounts/heads-dispatch.ts'
import { AddFolder } from './add-folder.tsx'
import { TitanNameEditor, type TitanIdentity } from './titan-title.tsx'

const EYEBROW = 'px-0.5 text-meta tracking-eyebrow text-muted uppercase'
const NAME_BUTTON = 'min-h-0 min-w-0 flex-1 cursor-text justify-start px-1.5 py-0.5 font-bold'

interface NewTitan extends TitanIdentity {
  folders: string[]
  accounts: string[]
}

export type CreateTitan = ReturnType<typeof useTitan>['createTitan']

function AccountsSelect({
  accounts,
  chosen,
  change,
}: {
  accounts: string[]
  chosen: string[]
  change({ chosen }: { chosen: string[] }): void
}) {
  const [
    open,
    toggleOpen,
  ] = useDisclosure({ initial: false })

  const toggle = ({ account }: { account: string }) => change({
    chosen: chosen.includes(account) ? chosen.filter(other => other !== account) : [
      ...chosen,
      account,
    ],
  })

  return (
    <>
      <Button
        variant="surface"
        className="min-h-7.5 flex-wrap justify-start gap-1.5 bg-surface px-2 py-1"
        aria-label="Accounts"
        aria-expanded={open}
        onClick={() => toggleOpen()}
      >
        {chosen.length ? chosen.map(account => <Chip key={account}>{account}</Chip>) : <span className="text-muted">Every account</span>}
      </Button>
      {open && (
        <div
          role="listbox"
          aria-label="Accounts"
          aria-multiselectable
          className="flex max-h-50 flex-col overflow-y-auto rounded-md border border-gold-line p-1"
        >
          {accounts.map(account => (
            <Button
              key={account}
              role="option"
              aria-selected={chosen.includes(account)}
              variant="menu-choice"
              className="min-h-8 flex-none py-1"
              onClick={() => toggle({ account })}
            >
              <span className="inline-flex w-3.5 flex-none! text-green">{chosen.includes(account) && <Icon name="check" size={ICON_SIZE.badge} />}</span>
              <Chip className="flex-none!">{account}</Chip>
            </Button>
          ))}
        </div>
      )}
    </>
  )
}

function NewTitanForm({
  titans,
  command,
  create,
  close,
}: {
  titans: TitanSummary[]
  command: Command
  create({ titan }: { titan: NewTitan }): void
  close(): void
}) {
  const taken = titans.map(titan => titan.name)
  const [
    identity,
    setIdentity,
  ] = useState<TitanIdentity>(() => pickName({ taken }))
  const [
    editing,
    setEditing,
  ] = useState(false)
  const [
    folders,
    setFolders,
  ] = useState<string[]>([])
  const [
    accounts,
    setAccounts,
  ] = useState<string[]>([])
  const { effective } = useTitanDispatch({ command })

  const add = () => {
    create({
      titan: {
        ...identity,
        folders,
        accounts,
      },
    })
    close()
  }

  return (
    <div className="new-titan flex flex-col gap-2">
      <span className={EYEBROW}>New Titan</span>
      {editing ? (
        <TitanNameEditor
          saved={identity}
          taken={taken}
          save={({
            name,
            icon,
          }) => {
            setIdentity({
              name,
              icon,
            })
            setEditing(false)
          }}
          cancel={() => setEditing(false)}
        />
      ) : (
        <span className="flex min-w-0 items-center gap-1.5">
          <Icon name={identity.icon} size={ICON_SIZE.heading} />
          <Button
            className={NAME_BUTTON}
            title="Click to edit"
            aria-label={`Edit ${identity.name}`}
            onClick={() => setEditing(true)}
          >
            <span className="titan-label truncate">{identity.name}</span>
          </Button>
        </span>
      )}
      <span className={EYEBROW}>Folders</span>
      <NameChips
        label="Folders"
        names={folders}
        icon="project"
        remove={({ name }) => setFolders(folders.filter(other => other !== name))}
      >
        <AddFolder
          folders={folders}
          connected
          add={({ folder }) => setFolders([
            ...folders,
            folder,
          ])}
        />
      </NameChips>
      <span className={EYEBROW}>Accounts</span>
      <AccountsSelect
        accounts={Object.keys(effective?.accounts ?? {})}
        chosen={accounts}
        change={({ chosen }) => setAccounts(chosen)}
      />
      <Button variant="primary" className="self-end" onClick={add}>Add Titan</Button>
    </div>
  )
}

export function NewTitanMenu({
  titans,
  connected,
  command,
  createTitan,
  notify,
}: {
  titans: TitanSummary[]
  connected: boolean
  command: Command
  createTitan: CreateTitan
  notify({ text }: { text: string }): void
}) {
  const create = async ({ titan }: { titan: NewTitan }) => {
    try {
      await createTitan(titan)
    } catch (error) {
      notify({ text: error instanceof Error ? error.message : String(error) })
    }
  }

  return (
    <Popover
      label="New Titan"
      below
      disabled={!connected}
      className="new-menu flex flex-none"
      as={AddChip}
    >
      {({ close }) => (
        <NewTitanForm
          titans={titans}
          command={command}
          create={create}
          close={close}
        />
      )}
    </Popover>
  )
}
