import { IconButton } from '#web-shared/ui/icon-button.tsx'
import { ModelPicker, ModelMenu, ModelResults } from './model-menu.tsx'
import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { filterRows, prepareRow } from '#chat/suggestion-matches.ts'
import type { AgentConfig } from '#workers/model.ts'
import type { EffectiveDispatch, Harness } from '#accounts/dispatch-config.ts'
import { accountLabel } from '#accounts/account-choice.ts'
import { withPick } from '#titan/agent-to-run.ts'
import type { Command } from '#web-connection/connection.ts'
import { Button } from '#web-shared/ui/controls.tsx'
import { ICON_SIZE, Icon } from '#web-shared/icons.tsx'
import { SearchBar } from '#web-shared/ui/search-bar.tsx'
import { Tooltip } from '#web-shared/ui/tooltip.tsx'
import { MenuOption } from '#web-shared/ui/menu-option.tsx'
import { useModels } from '#web-agents/agent-picker.tsx'
import { modelOptions } from './model-options.ts'
import { HARNESSES, PROVIDERS as AGENT_PROVIDERS } from '#agents/providers.ts'
import { useAgentDiscovery } from '#web-setup/agent-discovery.ts'

export const PROVIDERS = HARNESSES.map(harness => ({
  harness,
  label: AGENT_PROVIDERS[harness].name,
  icon: AGENT_PROVIDERS[harness].icon,
}))

export const ACCOUNT_SETTINGS = 'othrys-account-settings'
const HOLD_MS = 500

export type Provider = (typeof PROVIDERS)[number]

// Every harness Othrys runs has an entry in PROVIDERS.
export const providerFor = ({ harness }: { harness: Harness }): Provider =>
  PROVIDERS.find(item => item.harness === harness)!

export const accountName = ({
  account,
  effective,
}: {
  account?: string
  effective?: EffectiveDispatch
}) => account ? accountLabel({
  name: account,
  account: effective?.accounts[account],
}) : 'No account'

// A menu's title row, with a back arrow when it has somewhere to return to.
export function MenuHead({
  title,
  back,
  action,
}: {
  title: string
  back?(): void
  action?: ReactNode
}) {
  return (
    <div className="account-model-head flex min-h-7 items-center gap-1.5 [&>strong]:text-ui">
      {back && (
        <IconButton
          icon="arrow_left"
          label="Back"
          size="menu"
          iconSize={ICON_SIZE.control}
          onClick={back}
        />
      )}
      <strong className="flex-1">{title}</strong>
      {action}
    </div>
  )
}

interface Choice {
  value: string
  label: string
  icon?: string
}

export interface Selection {
  agent: AgentConfig
  lastUsed?: AgentConfig
  account?: string
  effective: EffectiveDispatch
  command: Command
  connected: boolean
  // For a list whose models run on the account quota picks: the account step is left out.
  quotaPicksAccount?: boolean
  firstStep?: 'provider' | 'model'
  change({ next }: { next: AgentConfig }): void
  defaultModel?({
    harness,
    account,
  }: Pick<AgentConfig, 'harness' | 'account'>): string | undefined
  saveDefault?({ next }: { next: AgentConfig }): void
}

// The provider, account and model steps, exported so a containing menu can open them.
export function SelectionMenu({
  agent,
  account,
  effective,
  command,
  connected,
  quotaPicksAccount = false,
  firstStep = 'provider',
  change,
  defaultModel,
  saveDefault,
  lastUsed,
  close,
  done = close,
  back,
}: Selection & {
  close(): void
  // After a model is picked; closes the popover unless a containing menu returns to its own list.
  done?(): void
  // Leaves the providers step for a containing menu.
  back?(): void
}) {
  const [
    step,
    setStep,
  ] = useState<'provider' | 'account' | 'model'>(firstStep)
  const [
    harness,
    setHarness,
  ] = useState<Harness>(agent.harness)
  const [
    selectedAccount,
    setAccount,
  ] = useState(account)
  const [
    query,
    setQuery,
  ] = useState('')
  const [
    active,
    setActive,
  ] = useState(0)
  const search = useRef<HTMLTextAreaElement>(null)
  const hold = useRef<{
    timer?: ReturnType<typeof setTimeout>
    done: boolean
  }>({ done: false })
  const id = useId()
  const catalog = useModels({
    harness,
    account: selectedAccount,
    folder: selectedAccount ? effective.accounts[selectedAccount]?.folder : undefined,
    command,
    connected: connected && step === 'model',
  })
  const provider = providerFor({ harness })
  const discovery = useAgentDiscovery({
    command,
    connected,
  })
  const discovered = discovery.value?.agents ?? []
  const selected = selectedAccount
    ? discovered.find(agent => agent.account === selectedAccount)
    : undefined
  const titansNotice = selected?.limitations.find(item => item.feature === 'titans')?.text
  const orderedAccounts = Object.entries(effective.accounts).toSorted((
    [left],
    [right],
  ) => {
    const leftMain = left === effective.dispatch.main
    const rightMain = right === effective.dispatch.main
    const main = Number(rightMain) - Number(leftMain)
    const leftIndex = discovered.findIndex(agent => agent.account === left)
    const rightIndex = discovered.findIndex(agent => agent.account === right)
    const rank = ({ index }: { index: number }) => index < 0 ? Number.MAX_SAFE_INTEGER : index

    const order = rank({ index: leftIndex }) - rank({ index: rightIndex })

    return order || main || left.localeCompare(right)
  })
  let choices: Choice[]

  if (step === 'provider') {
    const providers = new Map<string, Choice>()

    for (const [
      name,
      login,
    ] of orderedAccounts) {
      const metadata = providerFor({ harness: login.provider })
      const value = login.provider === 'agent' ? name : login.provider

      if (!providers.has(value)) {
        providers.set(
          value,
          {
            value,
            label: login.provider === 'agent' ? accountLabel({
              name,
              account: login,
            }) : metadata.label,
            icon: discovered.find(agent => agent.account === name)?.icon ?? metadata.icon,
          },
        )
      }
    }

    choices = [...providers.values()]
  } else if (step === 'account') {
    choices = orderedAccounts.filter(([
      , login,
    ]) => login.provider === harness)
      .map(([
        name,
        login,
      ]) => ({
        value: name,
        label: accountLabel({
          name,
          account: login,
        }),
        icon: provider.icon,
      }))
  } else {
    choices = modelOptions({
      models: catalog.models ?? [],
      selected: undefined,
    }).options
  }

  const filtered = filterRows({
    rows: choices.map(choice => prepareRow({
      item: {
        title: choice.label,
        choice,
      },
    })),
    query,
  }).map(({ row }) => row.item.choice)
  const stepName = {
    provider: 'providers',
    account: 'accounts',
    model: 'models',
  }[step]
  const title = {
    provider: 'Providers',
    account: `${provider.label} accounts`,
    model: quotaPicksAccount ? `${provider.label} models` : 'Models',
  }[step]
  const loading = step === 'model' && !catalog.models && !catalog.error
  const error = step === 'model' ? catalog.error : ''
  const pinnedModel = defaultModel?.({
    harness,
    account: selectedAccount,
  })
  const savedModel = pinnedModel && modelOptions({
    models: catalog.models ?? [],
    selected: pinnedModel,
  }).value
  const currentModel = agent.model && modelOptions({
    models: catalog.models ?? [],
    selected: agent.model,
  }).value
  const onModels = step === 'model'
  const onAgentAccount = onModels && harness === agent.harness && selectedAccount === account
  const hasAccountStep = !quotaPicksAccount && harness !== 'agent'
  const backTo = step === 'model' && hasAccountStep ? 'account' : 'provider'
  const leave = step === 'provider' ? back : () => navigate({ next: backTo })
  const addLabel = step === 'provider' ? 'Add provider in Settings' : 'Add account in Settings'

  useEffect(
    () => {
      search.current?.focus()
    },
    [step],
  )

  useEffect(
    () => {
      document.getElementById(`${id}-${active}`)?.scrollIntoView({ block: 'nearest' })
    },
    [
      id,
      active,
      query,
      step,
    ],
  )

  useEffect(
    () => () => clearTimeout(hold.current.timer),
    [],
  )

  const navigate = ({ next }: { next: typeof step }) => {
    setQuery('')
    setActive(0)
    setStep(next)
  }

  const choose = ({
    choice,
    pin = false,
  }: {
    choice: Choice
    pin?: boolean
  }) => {
    if (!connected) {
      return
    }

    if (step === 'provider') {
      const custom = effective.accounts[choice.value]
      setHarness(custom?.provider ?? choice.value as Harness)
      setAccount(custom ? choice.value : undefined)
      navigate({ next: custom || quotaPicksAccount ? 'model' : 'account' })

      return
    }

    if (step === 'account') {
      setAccount(choice.value)
      navigate({ next: 'model' })

      return
    }

    const next = withPick({
      present: agent,
      pick: {
        harness,
        account: selectedAccount,
        model: choice.value,
      },
    })

    change({ next })

    if (pin) {
      saveDefault?.({ next })
    }

    done()
  }

  const keyboard = ({ event }: { event: KeyboardEvent<HTMLDivElement> }) => {
    if (event.nativeEvent.isComposing) {
      return
    }

    const fromSearch = event.target === search.current

    if ([
      'ArrowDown',
      'ArrowUp',
      'Home',
      'End',
    ].includes(event.key) && fromSearch) {
      event.preventDefault()
      const last = Math.max(
        0,
        filtered.length - 1,
      )
      const next = {
        Home: 0,
        End: last,
        ArrowDown: active + 1,
        ArrowUp: active - 1,
      }[event.key]!
      setActive(Math.max(
        0,
        Math.min(
          last,
          next,
        ),
      ))
    } else if (event.key === 'Enter' && fromSearch && filtered[active]) {
      event.preventDefault()
      choose({
        choice: filtered[active],
        pin: !!saveDefault && (event.metaKey || event.ctrlKey),
      })
    }
  }

  const add = () => {
    close()
    window.dispatchEvent(new CustomEvent(
      ACCOUNT_SETTINGS,
      { detail: { harness: step === 'provider' ? undefined : harness } },
    ))
  }

  return (
    <ModelMenu keyboard={keyboard}>
      <MenuHead
        title={title}
        back={leave}
        action={onModels && (
          <IconButton
            icon="reset"
            label={catalog.reloading ? 'Reloading models' : 'Reload models'}
            size="menu"
            iconSize={ICON_SIZE.control}
            disabled={!connected || catalog.reloading}
            onClick={catalog.reload}
          />
        )}
      />
      <SearchBar
        label={`Search ${stepName}`}
        query={query}
        inputRef={search}
        setQuery={({ query }) => {
          setQuery(query); setActive(0)
        }}
        placeholder={`Search ${stepName}…`}
        combobox={{
          expanded: true,
          controls: id,
          activeDescendant: filtered[active] ? `${id}-${active}` : undefined,
        }}
      />
      {onModels && titansNotice && <p className="text-meta text-muted">{titansNotice}</p>}
      <ModelResults

        role="listbox"
        id={id}
        aria-label={title}
      >
        {loading && <p role="status">Loading models…</p>}
        {error && <p role="alert">{error}</p>}
        {!loading && !error && filtered.length === 0 && (
          <p role="status">{query ? 'No matches.' : 'No options available.'}</p>
        )}
        {filtered.map((
          choice,
          index,
        ) => {
          const current = onAgentAccount && choice.value === currentModel
          const wasUsed = onModels && lastUsed?.harness === harness
            && lastUsed.account === selectedAccount && lastUsed.model === choice.value
          const pinned = onModels && choice.value === savedModel
          const defaultText = pinned
            ? 'Default for new Titans'
            : 'Set as default for new Titans'
          const mark = onModels
            ? current && <Icon name="check" size={ICON_SIZE.control} />
            : <Icon name="chevron_right" size={ICON_SIZE.control} />

          return (
            <MenuOption
              className="account-model-option"
              compact
              aria-label={choice.label}
              selected={current}
              active={active === index}
              disabled={!connected}
              id={`${id}-${index}`}
              key={choice.value}
              onPointerMove={() => setActive(index)}
              onFocus={() => setActive(index)}
            >
              <Button
                className="account-model-choose"
                variant="menu-choice"
                disabled={!connected}
                onPointerDown={event => {
                  hold.current.done = false
                  clearTimeout(hold.current.timer)

                  if (step === 'model' && saveDefault && event.pointerType !== 'mouse') {
                    hold.current.timer = setTimeout(
                      () => {
                        hold.current.done = true
                        choose({
                          choice,
                          pin: true,
                        })
                      },
                      HOLD_MS,
                    )
                  }
                }}
                onPointerUp={() => clearTimeout(hold.current.timer)}
                onPointerCancel={() => clearTimeout(hold.current.timer)}
                onClick={event => {
                  if (!hold.current.done) {
                    choose({
                      choice,
                      pin: step === 'model' && !!saveDefault && (event.metaKey || event.ctrlKey),
                    })
                  }
                }}
              >
                {choice.icon && <Icon name={choice.icon} size={ICON_SIZE.toolbar} />}
                <span>{choice.label}</span>
                {wasUsed && <small className="muted">Last used</small>}
                {mark}
              </Button>
              {step === 'model' && saveDefault && (
                <Tooltip content={defaultText}>
                  <IconButton
                    className="account-model-pin text-muted aria-pressed:text-gold"
                    size="menu"
                    icon={pinned ? 'pinned' : 'pin'}
                    disabled={!connected}
                    label={`${defaultText}: ${choice.label}`}
                    aria-pressed={pinned}
                    onClick={() => choose({
                      choice,
                      pin: true,
                    })}
                  />
                </Tooltip>
              )}
            </MenuOption>
          )
        })}
      </ModelResults>
      {step !== 'model' && harness !== 'agent' && (
        <div className="account-model-add flex-none border-t border-line pt-2 [&>.button]:w-full [&>.button]:text-ui [&>p]:mx-0 [&>p]:mt-1.25 [&>p]:mb-0 [&>p]:text-center [&>p]:text-meta [&>p]:text-muted">
          <Button variant="surface" onClick={add}><Icon name="plus" size={ICON_SIZE.control} />{addLabel}</Button>
          <p>Or ask Titan to add it for you.</p>
        </div>
      )}
    </ModelMenu>
  )
}

export const AccountModelLabel = ({
  model,
  account,
}: {
  model: string
  account: string
}) => (
  <span className="account-model-label flex max-w-45 min-w-0 flex-col text-left leading-prose-heading [&>small]:truncate [&>small]:text-meta [&>small]:text-muted [&>span]:truncate [&>span]:text-ui">
    <span>{model}</span>
    <small>{account}</small>
  </span>
)

export function AccountModelPicker({
  label,
  modelLabel,
  accountText,
  disabled,
  invalid,
  describedBy,
  ...selection
}: Selection & {
  label: string
  modelLabel: string
  accountText: string
  disabled?: boolean
  invalid?: boolean
  describedBy?: string
}) {
  const provider = providerFor({ harness: selection.agent.harness })

  return (
    <ModelPicker
      label={`${label}: ${provider.label} · ${accountText} · ${modelLabel}`}
      chevronSize={ICON_SIZE.inline}
      disabled={disabled}
      invalid={invalid}
      describedBy={describedBy}
      trigger={(
        <>
          <Icon name={provider.icon} size={ICON_SIZE.heading} />
          <AccountModelLabel model={modelLabel} account={accountText} />
        </>
      )}
    >
      {({ close }) => <SelectionMenu {...selection} close={close} />}
    </ModelPicker>
  )
}
