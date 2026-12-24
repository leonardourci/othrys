import { useRef, useState, type KeyboardEvent } from 'react'
import type { TitanSummary } from '#core/server-titans.ts'
import { POLIS_COLORS, POLIS_ICONS, pickPolis } from '#poleis/looks.ts'
import type { Polis } from '#poleis/poleis.service.ts'
import { pickName } from '#titan/titan-names.ts'
import { filterRows, prepareRow } from '#titan/suggestion-matches.ts'
import type { Command } from '#web-app/connection.ts'
import { AccountChip } from '#web-models/account-chip.tsx'
import { ICON_SIZE, Icon } from '#web-shared/icons.tsx'
import { Chip } from '#web-shared/ui/chip.tsx'
import { Button, Input } from '#web-shared/ui/controls.tsx'
import { IconPicker } from '#web-shared/ui/icon-picker.tsx'
import { polisIconId } from '#web-shared/ui/icons/identity.ts'
import { Popover } from '#web-shared/ui/popover.tsx'
import { SuggestionPicker, type PickerItem } from '#web-shared/ui/suggestion-picker.tsx'
import { TitanNameEditor, type TitanIdentity } from '#web-titan/titan-title.tsx'
import { useTitanDispatch } from '#web-workers/heads-dispatch.ts'
import { polisGroups, polisTone } from './polis-bar.tsx'
import { titanTitle } from './view.ts'

const EYEBROW = 'px-0.5 text-meta tracking-eyebrow text-muted uppercase'
const POLIS_ICON_IDS = POLIS_ICONS.map(icon => polisIconId({ icon }))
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
  const [
    searching,
    setSearching,
  ] = useState(false)
  const [
    active,
    setActive,
  ] = useState(0)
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

  const choose = ({ item }: { item: PickerItem }) => {
    setPolis(item.key)
    setQuery('')
    setSearching(false)
  }

  const keys = ({ event }: { event: KeyboardEvent<HTMLInputElement> }) => {
    const steps: Record<string, number> = {
      ArrowDown: 1,
      ArrowUp: -1,
    }
    const picked = matches[active]?.row.item

    if (event.key in steps && matches.length) {
      event.preventDefault()
      setActive((active + steps[event.key]! + matches.length) % matches.length)
    } else if ((event.key === 'Enter' || event.key === 'Tab') && picked) {
      event.preventDefault()
      choose({ item: picked })
    } else if (event.key === 'Escape' && searching) {
      event.preventDefault()
      event.stopPropagation()
      setSearching(false)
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
      <Input
        ref={field}
        aria-label="Polis"
        role="combobox"
        aria-expanded={searching}
        placeholder="Type to find a polis"
        value={query}
        onFocus={() => setSearching(true)}
        onBlur={() => setSearching(false)}
        onChange={event => {
          setQuery(event.target.value)
          setActive(0)
          setSearching(true)
        }}
        onKeyDown={event => keys({ event })}
      />
      {searching && (
        <SuggestionPicker
          id="new-titan-poleis"
          below
          anchor={field}
          matches={matches}
          active={active}
          choose={choose}
          label="Poleis"
          empty="No polis matches."
        />
      )}
      <Button variant="primary" className="self-end" onClick={add}>Add to {polis}</Button>
      <Button variant="menu-choice" className="flex-none border-t-line!" onClick={newPolis}>
        <Icon name={polisIconId({ icon: 'temple' })} size={ICON_SIZE.inline} />
        <span>New polis</span>
      </Button>
    </div>
  )
}

function ColorChoice({
  color,
  chosen,
  pick,
}: {
  color: string
  chosen: boolean
  pick(): void
}) {
  const ring = chosen ? 'ring-2 ring-polis ring-offset-2 ring-offset-surface' : ''

  return (
    <Button
      role="radio"
      aria-checked={chosen}
      aria-label={color}
      className={`size-6 min-h-0 rounded-full bg-polis p-0 text-surface enabled:hover:bg-polis ${polisTone({ color })} ${ring}`}
      onClick={pick}
    >{chosen && <Icon name="check" size={ICON_SIZE.badge} />}
    </Button>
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
  const [look] = useState(() => pickPolis({ taken: Object.keys(poleis) }))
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
  ] = useState(polisIconId({ icon: look.icon }))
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
  const { effective } = useTitanDispatch({ command })
  const registered = Object.keys(effective?.accounts ?? {})

  return (
    <div className={`new-polis flex flex-col gap-2 ${polisTone({ color })}`}>
      <span className={EYEBROW}>New polis</span>
      <span className="flex min-w-0 items-center gap-1.5 text-polis">
        <IconPicker
          label="Change icon"
          value={icon}
          choices={POLIS_ICON_IDS}
          size={ICON_SIZE.heading}
          pick={({ icon }) => setIcon(icon)}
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
      <div role="radiogroup" aria-label="Color" className="flex items-center gap-2 px-0.5">
        {POLIS_COLORS.map(choice => (
          <ColorChoice
            key={choice}
            color={choice}
            chosen={choice === color}
            pick={() => setColor(choice)}
          />
        ))}
      </div>
      <FolderChips folders={folders} change={({ folders }) => setFolders(folders)} />
      <AccountsSelect
        accounts={registered}
        chosen={accounts}
        change={({ chosen }) => setAccounts(chosen)}
      />
      <span className="flex justify-end gap-1.5">
        <Button variant="surface" onClick={close}>Cancel</Button>
        <Button variant="primary" disabled>Make polis</Button>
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
