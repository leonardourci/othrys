import { ComposerUsageContext } from '#web-chat/composer-ui.tsx'
import { ModelPicker, ModelMenu, ModelResults } from '#web-accounts/model-menu.tsx'
import { useContext, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from 'react'
import { Button, type Option } from '#web-shared/ui/controls.tsx'
import { ICON_SIZE, Icon } from '#web-shared/icons.tsx'
import { MenuOption } from '#web-shared/ui/menu-option.tsx'
import {
  AccountModelLabel,
  MenuHead,
  providerFor,
  SelectionMenu,
  type Provider,
  type Selection,
} from '#web-accounts/account-model-picker.tsx'

export interface SettingChoice {
  field: 'effort'
  title: string
  value: string
  options: Option[]
  disabled: boolean
  choose({ value }: { value: string }): void
}

export interface FastSetting {
  on: boolean
  disabled: boolean
  // What Fast reaches beyond this agent, shown when hovering its row.
  note?: string
  toggle(): void
}

type Step = 'settings' | 'model' | SettingChoice['field']

const currentOption = ({ choice }: { choice: SettingChoice }) =>
  choice.options.find(option => option.value === choice.value)

const valueLabel = ({ choice }: { choice: SettingChoice }) =>
  currentOption({ choice })?.label ?? choice.value

const CHOICE_ICONS = {
  effort: 'effort-high',
}

export const choiceIcon = ({ choice }: { choice: SettingChoice }) =>
  currentOption({ choice })?.icon ?? CHOICE_ICONS[choice.field]

interface PickerPlace {
  folded: boolean
  ownLine: boolean
  compact: boolean
}

const BUTTON_HEIGHTS_FOR_PICKERS_BESIDE_BUTTONS = 17
const COMPACT_COMPOSER_WIDTH = 544

const needsOwnLine = ({ bar }: { bar: HTMLElement }) => {
  const buttonHeight = parseFloat(getComputedStyle(bar).minHeight)

  return bar.clientWidth < buttonHeight * BUTTON_HEIGHTS_FOR_PICKERS_BESIDE_BUTTONS
}

export function usePickerPlace({
  room,
  row,
}: {
  room: RefObject<HTMLElement | null>
  row: RefObject<HTMLElement | null>
}) {
  const [
    place,
    setPlace,
  ] = useState<PickerPlace>({
    folded: false,
    ownLine: false,
    compact: false,
  })

  const restoreFocus = useRef(false)
  const latest = useRef(place)

  useLayoutEffect(
    () => {
      if (restoreFocus.current) {
        room.current?.querySelector<HTMLButtonElement>('.agent-settings-menu button, .agent-pickers-row button')?.focus()
        restoreFocus.current = false
      }
    },
    [
      place.folded,
      room,
    ],
  )

  useLayoutEffect(
    () => {
      const roomElement = room.current
      const rowElement = row.current

      if (!roomElement || !rowElement) {
        return
      }

      const bar = roomElement.closest<HTMLElement>('.composer-bar')
      const composer = roomElement.closest<HTMLElement>('.composer')

      const fit = () => {
        const compact = composer !== null
          && composer.getBoundingClientRect().width < COMPACT_COMPOSER_WIDTH
        const ownLine = !compact && bar !== null && needsOwnLine({ bar })
        const space = ownLine ? bar.clientWidth : roomElement.clientWidth
        const next = {
          ownLine,
          compact,
          folded: compact || rowElement.offsetWidth > space,
        }
        const now = latest.current
        const focusInside = roomElement.contains(document.activeElement)

        if (now.folded && focusInside) {
          next.folded = true
        }

        if (now.folded !== next.folded && focusInside) {
          restoreFocus.current = true
        }

        const unchanged = now.folded === next.folded
          && now.ownLine === next.ownLine && now.compact === next.compact

        if (!unchanged) {
          latest.current = next
          setPlace(next)
        }
      }

      fit()
      const observer = new ResizeObserver(fit)
      observer.observe(roomElement)
      observer.observe(rowElement)

      if (bar) {
        observer.observe(bar)
      }

      if (composer) {
        observer.observe(composer)
      }

      const leave = (event: FocusEvent) => {
        const target = event.relatedTarget

        if (!(target instanceof Node) || !roomElement.contains(target)) {
          fit()
        }
      }

      roomElement.addEventListener(
        'focusout',
        leave,
      )

      return () => {
        observer.disconnect()
        roomElement.removeEventListener(
          'focusout',
          leave,
        )
      }
    },
    [
      room,
      row,
    ],
  )

  return place
}

// Arrow keys move focus between a list's rows; Backspace returns to the Settings list.
const listKeys = ({
  event,
  back,
}: {
  event: KeyboardEvent<HTMLDivElement>
  back?(): void
}) => {
  const rows = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('.account-model-choose:not(:disabled)')]
  const at = rows.findIndex(row => row === document.activeElement)

  if (event.key === 'Backspace' && back) {
    event.preventDefault()
    back()

    return
  }

  const step = {
    ArrowDown: 1,
    ArrowUp: -1,
  }[event.key]

  if (!step || !rows.length) {
    return
  }

  event.preventDefault()
  rows[Math.max(
    0,
    Math.min(
      rows.length - 1,
      at + step,
    ),
  )].focus()
}

function MenuList({
  title,
  back,
  children,
}: {
  title: string
  back?(): void
  children: ReactNode
}) {
  const list = useRef<HTMLDivElement>(null)

  useEffect(
    () => {
      const current = list.current?.querySelector<HTMLButtonElement>('[data-current] > .account-model-choose:not(:disabled)')
      const first = list.current?.querySelector<HTMLButtonElement>('.account-model-choose:not(:disabled)')
      const target = current ?? first
      target?.focus()
    },
    [],
  )

  return (
    <ModelMenu

      keyboard={({ event }) => listKeys({
        event,
        back,
      })}
    >
      <MenuHead title={title} back={back} />
      <ModelResults

        role="listbox"
        aria-label={title}
        ref={list}
      >
        {children}
      </ModelResults>
    </ModelMenu>
  )
}

function SettingsMenuRow({
  icon,
  name,
  value,
  drills,
  pressed,
  current,
  note,
  disabled,
  onClick,
}: {
  icon: string
  name: string
  value: string
  drills?: boolean
  pressed?: boolean
  // The row the owner last left, focused again when the list returns.
  current?: boolean
  note?: string
  disabled: boolean
  onClick(): void
}) {
  return (
    <MenuOption
      className="account-model-option"
      compact
      aria-label={`${name}: ${value}`}
      data-current={current || undefined}
      disabled={disabled}
    >
      <Button
        className="account-model-choose agent-setting-row aria-pressed:[&>svg:first-child]:text-gold"
        variant="menu-choice"
        aria-pressed={pressed}
        title={note}
        disabled={disabled}
        onClick={onClick}
      >
        <Icon name={icon} size={ICON_SIZE.toolbar} />
        <span className="agent-setting-text flex min-w-0 flex-col items-start gap-0.5 whitespace-normal [&>small]:text-ui [&>small]:break-words [&>small]:text-muted"><span>{name}</span><small>{value}</small></span>
        {drills && <Icon name="chevron_right" size={ICON_SIZE.control} />}
      </Button>
    </MenuOption>
  )
}

function ChoiceList({
  choice,
  back,
}: {
  choice: SettingChoice
  back(): void
}) {
  return (
    <MenuList title={choice.title} back={back}>
      {choice.options.map(option => {
        const current = option.value === choice.value

        return (
          <MenuOption
            className="account-model-option"
            compact
            aria-label={option.label}
            selected={current}
            data-current={current || undefined}
            disabled={choice.disabled}
            key={option.value}
          >
            <Button
              className="account-model-choose"
              variant="menu-choice"
              disabled={choice.disabled}
              onClick={() => {
                choice.choose({ value: option.value })
                back()
              }}
            >
              {option.icon && <Icon name={option.icon} size={ICON_SIZE.toolbar} />}
              <span>{option.label}</span>
              {current && <Icon name="check" size={ICON_SIZE.control} />}
            </Button>
          </MenuOption>
        )
      })}
    </MenuList>
  )
}

function SettingsMenu({
  provider,
  selection,
  modelLabel,
  accountText,
  choices,
  fast,
  close,
  usage,
}: {
  usage?: ReactNode
  provider: Provider
  selection: Selection
  modelLabel: string
  accountText: string
  choices: SettingChoice[]
  fast?: FastSetting
  close(): void
}) {
  const [
    step,
    setStep,
  ] = useState<Step>('settings')
  const [
    left,
    setLeft,
  ] = useState<Step>('model')
  const toSettings = () => setStep('settings')

  const open = ({ next }: { next: Step }) => {
    setLeft(next)
    setStep(next)
  }

  const opened = choices.find(choice => choice.field === step)

  if (step === 'model') {
    return (
      <SelectionMenu
        {...selection}
        close={close}
        done={toSettings}
        back={toSettings}
      />
    )
  }

  if (opened) {
    return <ChoiceList choice={opened} back={toSettings} />
  }

  return (
    <MenuList title="Settings">
      <SettingsMenuRow
        icon={provider.icon}
        name="Model"
        value={`${modelLabel} · ${accountText}`}
        drills
        current={left === 'model'}
        disabled={!selection.connected}
        onClick={() => open({ next: 'model' })}
      />
      {choices.map(choice => (
        <SettingsMenuRow
          key={choice.field}
          icon={choiceIcon({ choice })}
          name={choice.title}
          value={valueLabel({ choice })}
          drills
          current={left === choice.field}
          disabled={choice.disabled}
          onClick={() => open({ next: choice.field })}
        />
      ))}
      {usage}
      {fast && (
        <SettingsMenuRow
          icon={fast.on ? 'fast-on' : 'fast'}
          name="Fast"
          value={fast.on ? 'On' : 'Off'}
          pressed={fast.on}
          note={fast.note}
          disabled={fast.disabled}
          onClick={fast.toggle}
        />
      )}
    </MenuList>
  )
}

export function AgentSettingsMenu({
  label,
  selection,
  modelLabel,
  accountText,
  choices,
  fast,
  disabled,
  iconSize,
  compact = false,
}: {
  compact?: boolean
  label: string
  selection: Selection
  modelLabel: string
  accountText: string
  choices: SettingChoice[]
  fast?: FastSetting
  disabled: boolean
  iconSize: number
}) {
  const usage = useContext(ComposerUsageContext)
  const provider = providerFor({ harness: selection.agent.harness })
  const effort = choices.find(choice => choice.field === 'effort')
  const fastText = fast && `Fast ${fast.on ? 'on' : 'off'}`
  const summary = [
    selection.agent.harness === 'agent' ? undefined : provider.label,
    accountText,
    modelLabel,
    ...choices.map(choice => `${choice.title} ${valueLabel({ choice })}`),
    fastText,
  ].filter(Boolean).join(' · ')

  const triggerAlignment = compact ? '[&>.button]:justify-start' : ''

  return (
    <ModelPicker
      label={`${label}: ${summary}`}
      className={`agent-settings-menu max-w-full min-w-0 flex-1 [&>.button]:w-full ${triggerAlignment}`}
      chevronSize={ICON_SIZE.inline}
      disabled={disabled && !compact}
      trigger={(
        <>
          <Icon name={provider.icon} size={iconSize} />
          {!compact && <span className="min-w-0 flex-1"><AccountModelLabel model={modelLabel} account={accountText} /></span>}
          {!compact && effort && (
            <Icon
              name={choiceIcon({ choice: effort })}
              size={iconSize}
            />
          )}
          {!compact && effort && <span className="agent-settings-effort shrink-0 text-muted in-[.card]:hidden max-small-phone:hidden">{valueLabel({ choice: effort })}</span>}
        </>
      )}
    >
      {({ close }) => (
        <SettingsMenu
          provider={provider}
          selection={selection}
          modelLabel={modelLabel}
          accountText={accountText}
          choices={choices}
          fast={fast}
          usage={compact ? usage : undefined}
          close={close}
        />
      )}
    </ModelPicker>
  )
}
