import { useRef, useState, type KeyboardEvent } from 'react'
import type { TitanSummary } from '#connection/server-titans.ts'
import { pickPolis } from '#poleis/looks.ts'
import type { Polis } from '#poleis/poleis.service.ts'
import { pickName } from '#titan/titan-names.ts'
import { filterRows, prepareRow } from '#chat/suggestion-matches.ts'
import type { Command, useTitan } from '#web-connection/connection.ts'
import { ICON_SIZE, Icon } from '#web-shared/icons.tsx'
import { AddChip, Chip } from '#web-shared/ui/chip.tsx'
import { Button, Input, useBusy } from '#web-shared/ui/controls.tsx'
import { IconPicker } from '#web-shared/ui/icon-picker.tsx'
import { polisIconId } from '#web-shared/ui/icons/identity.ts'
import { Popover } from '#web-shared/ui/popover.tsx'
import { SearchBar } from '#web-shared/ui/search-bar.tsx'
import { SuggestionPicker, type PickerItem } from '#web-shared/ui/suggestion-picker.tsx'
import { TitanNameEditor, type TitanIdentity } from '#web-titan/titan-title.tsx'
import { AddFolder } from '#web-poleis/add-folder.tsx'
import { NameChips } from '#web-poleis/polis-chips.tsx'
import { useTitanDispatch } from '#web-accounts/heads-dispatch.ts'
import { polisGroups } from '#web-poleis/polis-bar.tsx'
import { ColorChoices, POLIS_ICON_IDS, polisIconOf, polisTone } from '#web-poleis/polis-looks.tsx'
import { titanTitle } from './view.ts'

const EYEBROW = 'px-0.5 text-meta tracking-eyebrow text-muted uppercase'
const NAME_BUTTON = 'min-h-0 min-w-0 flex-1 cursor-text justify-start px-1.5 py-0.5 font-bold'

interface NewTitan {
  name: string
  icon: string
  polis: string
}

export type CreateTitan = ReturnType<typeof useTitan>['createTitan']

function NewTitanForm({
  titans,
  poleis,
  polis: startPolis,
  create,
  close,
  newPolis,
}: {
  titans: TitanSummary[]
  poleis: Record<string, Polis>
  polis: string
  create({ titan }: { titan: NewTitan }): void
  close(): void
  newPolis(): void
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
    polis,
    setPolis,
  ] = useState(startPolis)
  const [
    query,
    setQuery,
  ] = useState('')
  const field = useRef<HTMLTextAreaElement>(null)
  const rows = polisGroups({
    titans,
    poleis,
  }).map(group => prepareRow<PickerItem>({
    item: {
      key: group.name,
      title: group.name,
      detail: group.titans.map(titanTitle).join(', '),
      icons: [polisIconId({ icon: group.icon ?? 'temple' })],
      tone: `${polisTone(group)} text-polis`,
    },
  }))
  const matches = filterRows({
    rows,
    query,
  })

  const active = Math.max(
    matches.findIndex(match => match.row.item.key === polis),
    0,
  )

  const choose = ({ item }: { item: PickerItem }) => {
    setPolis(item.key)
    setQuery('')
  }

  const keys = ({ event }: { event: KeyboardEvent<HTMLTextAreaElement> }) => {
    const steps: Record<string, number> = {
      ArrowDown: 1,
      ArrowUp: -1,
    }
    const step = steps[event.key]
    const typed = query && matches[active]?.row.item

    if (step && matches.length) {
      event.preventDefault()
      setPolis(matches[(active + step + matches.length) % matches.length]!.row.item.key)
    } else if ((event.key === 'Enter' || event.key === 'Tab') && typed) {
      event.preventDefault()
      choose({ item: typed })
    }
  }

  const add = () => {
    create({
      titan: {
        ...identity,
        polis,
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
      <span className={EYEBROW}>In polis</span>
      <SearchBar
        inputRef={field}
        label="Search poleis"
        placeholder="Search poleis"
        query={query}
        setQuery={({ query }) => setQuery(query)}
        onKeyDown={keys}
      />
      <SuggestionPicker
        id="new-titan-poleis"
        inline
        anchor={field}
        matches={matches}
        active={active}
        choose={choose}
        label="Poleis"
        empty="No polis matches."
      />
      <Button variant="primary" className="self-end" onClick={add}>Add to {polis}</Button>
      <div className="border-t border-line pt-1">
        <Button variant="menu-choice" className="w-full" onClick={newPolis}>
          <Icon name={polisIconId({ icon: 'temple' })} size={ICON_SIZE.inline} />
          <span>New polis</span>
        </Button>
      </div>
    </div>
  )
}

function FolderChips({
  folders,
  poleis,
  change,
}: {
  folders: string[]
  poleis: Record<string, Polis>
  change({ folders }: { folders: string[] }): void
}) {
  return (
    <NameChips
      label="Folders"
      names={folders}
      icon="project"
      remove={({ name }) => change({ folders: folders.filter(other => other !== name) })}
    >
      <AddFolder
        folders={folders}
        poleis={poleis}
        connected
        add={({ folder }) => change({
          folders: [
            ...folders,
            folder,
          ],
        })}
      />
    </NameChips>
  )
}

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
    setOpen,
  ] = useState(false)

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
        onClick={() => setOpen(value => !value)}
      >
        {chosen.length ? chosen.map(account => <Chip key={account}>{account}</Chip>) : <span className="text-muted">Accounts</span>}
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

export function NewPolisForm({
  poleis,
  command,
  close,
}: {
  poleis: Record<string, Polis>
  command: Command
  close(): void
}) {
  const [look] = useState(() => pickPolis({ poleis }))
  const [
    name,
    setName,
  ] = useState(look.name)
  const [
    editing,
    setEditing,
  ] = useState(false)
  const [
    icon,
    setIcon,
  ] = useState(look.icon)
  const [
    color,
    setColor,
  ] = useState(look.color)
  const [
    folders,
    setFolders,
  ] = useState<string[]>([])
  const [
    accounts,
    setAccounts,
  ] = useState<string[]>([])
  const [
    refusal,
    setRefusal,
  ] = useState<string>()
  const [
    saving,
    save,
  ] = useBusy()
  const { effective } = useTitanDispatch({ command })
  const registered = Object.keys(effective?.accounts ?? {})
  const missing = accounts.length ? undefined : 'Add an account'
  const note = refusal ?? missing

  const make = () => save({
    save: async () => {
      setRefusal(undefined)

      try {
        await command({
          name: 'polis',
          args: [
            '--new',
            '--name',
            name,
            '--icon',
            icon,
            '--color',
            color,
            '--accounts',
            accounts.join(','),
            ...folders.length ? [
              '--folders',
              folders.join(','),
            ] : [],
            '--event-id',
            crypto.randomUUID(),
          ],
        })
        close()
      } catch (error) {
        setRefusal(error instanceof Error ? error.message : String(error))
      }
    },
  })

  return (
    <div className={`new-polis flex flex-col gap-2 ${polisTone({ color })}`}>
      <span className={EYEBROW}>New polis</span>
      <span className="flex min-w-0 items-center gap-1.5 text-polis">
        <IconPicker
          label="Change icon"
          value={polisIconId({ icon })}
          choices={POLIS_ICON_IDS}
          size={ICON_SIZE.heading}
          pick={({ icon: id }) => setIcon(polisIconOf({ id }) ?? icon)}
        />
        {editing ? (
          <Input
            autoFocus
            aria-label="Polis name"
            className="min-w-0 flex-1 font-bold text-ink"
            defaultValue={name}
            onBlur={event => {
              setName(event.target.value.trim() || name)
              setEditing(false)
            }}
            onKeyDown={event => {
              if (event.key === 'Enter' || event.key === 'Escape') {
                event.preventDefault()
                event.stopPropagation()
                event.currentTarget.blur()
              }
            }}
          />
        ) : (
          <Button
            className={`${NAME_BUTTON} text-ink`}
            title="Click to edit"
            aria-label={`Edit ${name}`}
            onClick={() => setEditing(true)}
          >
            <span className="truncate">{name}</span>
          </Button>
        )}
      </span>
      <ColorChoices color={color} pick={({ color: choice }) => setColor(choice)} />
      <FolderChips
        folders={folders}
        poleis={poleis}
        change={({ folders }) => setFolders(folders)}
      />
      <AccountsSelect
        accounts={registered}
        chosen={accounts}
        change={({ chosen }) => setAccounts(chosen)}
      />
      <span className="flex items-center justify-end gap-1.5">
        {note && <span role={refusal ? 'alert' : 'status'} className={`mr-auto text-meta ${refusal ? 'text-red' : 'text-muted'}`}>{note}</span>}
        <Button variant="surface" onClick={close}>Cancel</Button>
        <Button variant="primary" disabled={!!missing || saving} onClick={make}>Make polis</Button>
      </span>
    </div>
  )
}

export function NewMenu({
  label = 'New Titan or polis',
  titans,
  poleis,
  polis,
  connected,
  command,
  createTitan,
  notify,
}: {
  label?: string
  titans: TitanSummary[]
  poleis: Record<string, Polis>
  polis: string
  connected: boolean
  command: Command
  createTitan: CreateTitan
  notify({ text }: { text: string }): void
}) {
  const [
    form,
    setForm,
  ] = useState<'titan' | 'polis'>('titan')

  const create = async ({ titan }: { titan: NewTitan }) => {
    try {
      await createTitan(titan)
    } catch (error) {
      notify({ text: error instanceof Error ? error.message : String(error) })
    }
  }

  return (
    <Popover
      label={label}
      below
      disabled={!connected}
      className="new-menu flex flex-none"
      as={AddChip}
    >
      {({ close }) => {
        const done = () => {
          setForm('titan')
          close()
        }

        return form === 'titan' ? (
          <NewTitanForm
            titans={titans}
            poleis={poleis}
            polis={polis}
            create={create}
            close={done}
            newPolis={() => setForm('polis')}
          />
        ) : <NewPolisForm poleis={poleis} command={command} close={done} />
      }}
    </Popover>
  )
}
