import { useRef, useState, type KeyboardEvent } from 'react'
import type { TitanSummary } from '#core/server-titans.ts'
import { pickPolis } from '#poleis/looks.ts'
import type { Polis } from '#poleis/poleis.service.ts'
import { pickName } from '#titan/titan-names.ts'
import { filterRows, prepareRow } from '#titan/suggestion-matches.ts'
import type { Command } from '#web-app/connection.ts'
import { AccountChip } from '#web-models/account-chip.tsx'
import { ICON_SIZE, Icon } from '#web-shared/icons.tsx'
import { Chip } from '#web-shared/ui/chip.tsx'
import { Button, Input, useBusy } from '#web-shared/ui/controls.tsx'
import { IconPicker } from '#web-shared/ui/icon-picker.tsx'
import { polisIconId } from '#web-shared/ui/icons/identity.ts'
import { Popover } from '#web-shared/ui/popover.tsx'
import { SuggestionPicker, type PickerItem } from '#web-shared/ui/suggestion-picker.tsx'
import { TitanNameEditor, type TitanIdentity } from '#web-titan/titan-title.tsx'
import { useTitanDispatch } from '#web-workers/heads-dispatch.ts'
import { polisGroups } from './polis-bar.tsx'
import { ColorChoices, POLIS_ICON_IDS, polisIconOf, polisTone } from './polis-looks.tsx'
import { titanTitle } from './view.ts'

const EYEBROW = 'px-0.5 text-meta tracking-eyebrow text-muted uppercase'
const NAME_BUTTON = 'min-h-0 min-w-0 flex-1 cursor-text justify-start px-1.5 py-0.5 font-bold'

interface NewTitan {
  name: string
  icon: string
  polis: string
}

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
  const field = useRef<HTMLInputElement>(null)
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

  // The chosen polis stays marked; while a search hides it, the first match is the one Enter picks.
  const active = Math.max(
    matches.findIndex(match => match.row.item.key === polis),
    0,
  )

  const choose = ({ item }: { item: PickerItem }) => {
    setPolis(item.key)
    setQuery('')
  }

  const keys = ({ event }: { event: KeyboardEvent<HTMLInputElement> }) => {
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
      <Input
        ref={field}
        aria-label="Find a polis"
        placeholder="Type to find a polis"
        value={query}
        onChange={event => setQuery(event.target.value)}
        onKeyDown={event => keys({ event })}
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
  change,
}: {
  folders: string[]
  change({ folders }: { folders: string[] }): void
}) {
  const [
    draft,
    setDraft,
  ] = useState<string>()

  const addDraft = () => {
    const folder = draft?.trim()

    if (folder && !folders.includes(folder)) {
      change({
        folders: [
          ...folders,
          folder,
        ],
      })
    }

    setDraft(undefined)
  }

  return (
    <div className="flex min-h-7.5 flex-wrap items-center gap-1.5">
      {folders.map(folder => (
        <Chip
          key={folder}
          aria-label={`Remove ${folder}`}
          className="font-mono"
          onClick={() => change({ folders: folders.filter(other => other !== folder) })}
        >
          <Icon name="project" size={ICON_SIZE.badge} />{folder}
        </Chip>
      ))}
      {draft === undefined ? (
        <Chip className="font-mono" onClick={() => setDraft('')}><Icon name="plus" size={ICON_SIZE.badge} />folder</Chip>
      ) : (
        <Input
          autoFocus
          aria-label="Folder"
          className="min-w-0 flex-1 font-mono text-meta"
          placeholder="~/projects"
          value={draft}
          onChange={event => setDraft(event.target.value)}
          onBlur={addDraft}
          onKeyDown={event => {
            if (event.key === 'Enter') {
              event.preventDefault()
              addDraft()
            }

            if (event.key === 'Escape') {
              event.preventDefault()
              event.stopPropagation()
              setDraft(undefined)
            }
          }}
        />
      )}
    </div>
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
        className="min-h-7.5 flex-wrap justify-start gap-1 bg-surface px-2 py-1"
        aria-label="Accounts"
        aria-expanded={open}
        onClick={() => setOpen(value => !value)}
      >
        {chosen.length ? chosen.map(account => <AccountChip key={account} name={account} />) : <span className="text-muted">Accounts</span>}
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
              className="min-h-8 flex-none"
              onClick={() => toggle({ account })}
            >
              <span className="inline-flex w-3.5 flex-none! text-green">{chosen.includes(account) && <Icon name="check" size={ICON_SIZE.badge} />}</span>
              <AccountChip name={account} />
            </Button>
          ))}
        </div>
      )}
    </>
  )
}

function NewPolisForm({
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
      <FolderChips folders={folders} change={({ folders }) => setFolders(folders)} />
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

// The one + at the end of the bar: a new Titan in a polis you pick, or a new polis.
export function NewMenu({
  titans,
  poleis,
  polis,
  connected,
  command,
  create,
}: {
  titans: TitanSummary[]
  poleis: Record<string, Polis>
  polis: string
  connected: boolean
  command: Command
  create({ titan }: { titan: NewTitan }): void
}) {
  const [
    form,
    setForm,
  ] = useState<'titan' | 'polis'>('titan')

  return (
    <Popover
      label="New Titan or polis"
      below
      disabled={!connected}
      className="new-menu flex-none [&>.button]:size-7 [&>.button]:min-h-0 [&>.button]:rounded-full [&>.button]:border-dashed [&>.button]:border-line [&>.button]:p-0 [&>.button]:text-muted"
      trigger={<Icon name="plus" size={ICON_SIZE.control} />}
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
