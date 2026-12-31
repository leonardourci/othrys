import { useDisclosure } from '#web-shared/ui/disclosure.ts'
import { NotificationSettings } from '#web-notifications/settings.tsx'
import { VoiceSettingsEditor } from './voice.tsx'
import { BrowserProfile, ComputerUseSettings, NeverOpen } from './computer.tsx'
import type { MemoryFile } from '#memory/files.ts'
import { titansHaveName, TitansSettings } from '#web-titan/titans-settings.tsx'
import type { TitanWorkspace } from '#web-titan/titan-dialog.tsx'
import { ChipButton, ChipList } from '#web-shared/ui/chip.tsx'
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import type { TitanState } from '#store/model.ts'
import type { ViewPreferences } from '#preferences/model.ts'
import { DEFAULT_VIEW, VIEW_SIZE_LIMITS, patchView } from '#preferences/view.ts'
import { SEND_WAYS, type HelperSetting, type Settings } from '#settings/model.ts'
import { DEFAULT_LOG_DAYS, DEFAULT_LOG_MAX_MB, DEFAULT_SETTINGS, MAX_LOG_DAYS, MAX_LOG_MB, MAX_QUOTA_WARNING_PERCENT } from '#settings/settings.ts'
import type { UpgradeStatus } from '#upgrade/model.ts'
import type { AgentConfig } from '#workers/model.ts'
import type { Command } from '#web-connection/connection.ts'
import type { TitanSummary } from '#connection/server-titans.ts'
import { SettingsFrame, SettingsSection } from './settings-frame.tsx'
import { SettingsJson } from './settings-json.tsx'
import { SettingsLayout } from './settings-layout.tsx'
import { lastSection, TITANS_SECTION, rememberSection } from './section-route.ts'
import { About } from '#web-app/about.tsx'
import { NewTitanMenu, type CreateTitan } from '#web-titan/new-titan.tsx'
import { Button, NumberField, Switch } from '#web-shared/ui/controls.tsx'
import { ConfirmDialog } from '#web-shared/ui/confirm-dialog.tsx'
import { SearchBar } from '#web-shared/ui/search-bar.tsx'
import { Segmented } from '#web-shared/ui/segmented.tsx'
import { ICON_SIZE, Icon } from '#web-shared/icons.tsx'
import { SettingRow, SettingStack, SettingsRows } from '#web-shared/ui/setting-row.tsx'
import { usePageProjects, usePageTitans, useSharedSettings } from './shared-settings.ts'
import { helperForEveryTitan } from '#web-accounts/save-helper.ts'
import { ModelsSettings } from '#web-accounts/models-settings.tsx'
import { TitanPreview, CardTextPreview, ChatTextPreview, CodeTextPreview, ConversationPreview, DonePreview, LogDaysPreview, LogLinesPreview, LogSizePreview, ResetPreview, SendMenuPreview, ThemePreview } from './previews.tsx'
import { Help, HideDone } from './titan-settings.tsx'
import { changedIds, resetPatch } from './changed.ts'
import { AllowedHosts } from './allowed-hosts.tsx'
import { RemoteAccess } from './remote-access.tsx'
import { SEND_WAY } from '#web-chat/composer-queue.tsx'
import { keysInText, SETTINGS_ENTRIES, SETTINGS_SECTIONS, searchSettings, type SettingEntry, type SettingsMatch } from './entries.ts'

const UNITS: Record<string, string> = {
  quotaWarningPercent: '%',
  fontSize: 'px',
  chatFontSize: 'px',
  codeFontSize: 'px',
  defaultTitanWidth: 'px',
  doneAfterHours: 'h',
  logDays: 'd',
  logMaxMB: 'MB',
}
export const SETTING_PREVIEWS = new Set([
  'theme',
  'fontSize',
  'chatFontSize',
  'codeFontSize',
  'defaultTitanWidth',
  'resetWidths',
  'focusMode',
  'toolDetails',
  'thinkingDetails',
  'doneAfterHours',
  'logs',
  'logDays',
  'logMaxMB',
  'enterWhileWorking',
])
const WIDTH_SLIDER_MAX = 900
const WIDTH_MAX = 2400
// The sliders cover a month of logs and 2 GB; the fields take up to the limits.
const LOG_DAYS_SLIDER_MAX = 30
const LOG_SIZE_SLIDER_MAX = 2000
const LOG_SIZE_STEP = 50
const SUGGESTIONS = [
  'width',
  'model',
  'dark',
  'quota',
]
const THEMES = [
  {
    value: 'system',
    label: 'System',
    icon: 'theme-system',
  },
  {
    value: 'light',
    label: 'Light',
    icon: 'theme-light',
  },
  {
    value: 'dark',
    label: 'Dark',
    icon: 'theme-dark',
  },
]

const SEND_WAY_OPTIONS = SEND_WAYS.map(way => ({
  value: way,
  label: SEND_WAY[way].name,
}))

type Toggle = 'focusMode' | 'toolDetails' | 'thinkingDetails'

const WIDE_SETTING = 'settings-wide min-w-0 px-5 py-4 has-[>.models-settings]:p-0 has-[>.voice-settings]:p-0'
const FORMS = [
  {
    value: 'visual',
    label: 'Visual',
    icon: 'show',
  },
  {
    value: 'json',
    label: 'JSON',
    icon: 'json',
  },
]
const BARE_ROWS = 'rounded-none border-0 bg-transparent'
const MOVED_SECTIONS: Record<string, string> = {
  accounts: 'models',
  routine: 'models',
  rechecks: TITANS_SECTION,
  poleis: TITANS_SECTION,
}

interface Saving {
  view: ViewPreferences
  save({ patch }: { patch: Record<string, unknown> }): Promise<boolean>
}

interface Titan {
  settings: Settings
  accountSetup?: AgentConfig['harness']
}

// A slider's value while it moves, keyed by the setting it changes; undefined once it is let go.
type Slide = ({
  key,
  value,
}: {
  key: string
  value?: unknown
}) => void

const resetTo = ({ id }: { id: string }) => {
  const initial: unknown = DEFAULT_SETTINGS[id as keyof Settings]

  if (typeof initial === 'number') {
    return UNITS[id] ? `${initial} ${UNITS[id]}` : String(initial)
  }

  if (typeof initial === 'boolean') {
    return initial ? 'on' : 'off'
  }

  return typeof initial === 'string' ? initial : undefined
}

export function SettingPreview({
  entry,
  state,
  view,
  save,
  settings,
}: Saving & Titan & {
  entry: SettingEntry
  state: TitanState
}): ReactNode {
  switch (entry.id) {
    case 'theme':
      return <ThemePreview view={view} choose={({ theme }) => save({ patch: { theme } })} />
    case 'fontSize':
      return <CardTextPreview view={view} />
    case 'chatFontSize':
      return <ChatTextPreview view={view} />
    case 'codeFontSize':
      return <CodeTextPreview view={view} />
    case 'defaultTitanWidth':
      return <TitanPreview state={state} view={view} />
    case 'resetWidths':
      return <ResetPreview state={state} view={view} />
    case 'focusMode':
      return <ConversationPreview view={view} />
    case 'toolDetails':
    case 'thinkingDetails':
      return <ConversationPreview view={view} open />
    case 'doneAfterHours':
      return <DonePreview hours={settings.doneAfterHours} />
    case 'logs':
      return <LogLinesPreview mode={settings.logs} />
    case 'logDays':
      return <LogDaysPreview days={settings.logDays} maxMB={settings.logMaxMB} />
    case 'logMaxMB':
      return <LogSizePreview days={settings.logDays} maxMB={settings.logMaxMB} />
    case 'enterWhileWorking':
      return <SendMenuPreview enter={settings.enterWhileWorking} />
    default:
      return undefined
  }
}

function TextSize({
  id,
  label,
  view,
  save,
  slide,
}: Saving & {
  id: 'fontSize' | 'chatFontSize' | 'codeFontSize'
  label: string
  slide: Slide
}) {
  return (
    <NumberField
      label={label}
      value={view[id]}
      min={VIEW_SIZE_LIMITS[id].min}
      max={VIEW_SIZE_LIMITS[id].max}
      step={1}
      slider={{
        max: VIEW_SIZE_LIMITS[id].max,
        initial: DEFAULT_VIEW[id],
        unit: 'px',
      }}
      onChange={({ value }) => save({ patch: { [id]: value } })}
      onSlide={({ value }) => slide({
        key: id,
        value,
      })}
    />
  )
}

function ResetWidths({
  command,
  notify,
}: {
  command: Command
  notify({ text }: { text: string }): void
}) {
  const [
    confirming,
    toggleConfirming,
    closeConfirming,
  ] = useDisclosure({ initial: false })

  const reset = async () => {
    try {
      await command({
        name: 'layout',
        args: [
          'reset',
          '--all',
          '--event-id',
          crypto.randomUUID(),
        ],
      })

      return true
    } catch (error) {
      notify({ text: error instanceof Error ? error.message : String(error) })

      return false
    }
  }

  return (
    <>
      <Button onClick={toggleConfirming}>Reset widths in every Titan</Button>
      {confirming && (
        <ConfirmDialog
          title="Reset widths in every Titan?"
          confirm="Reset"
          onConfirm={reset}
          close={closeConfirming}
        >
          The chat and the project rows of every Titan go back to their default widths.
        </ConfirmDialog>
      )}
    </>
  )
}

export function SettingControl({
  entry,
  view,
  save,
  slide,
  command,
  notify,
  upgrade,
  startUpgrade,
  settings,
  connected,
  accountSetup,
  saveHelper,
}: Saving & Titan & {
  saveHelper({ helper }: { helper: HelperSetting }): void
  entry: SettingEntry
  state: TitanState
  slide: Slide
  command: Command
  notify({ text }: { text: string }): void
  upgrade?: UpgradeStatus
  startUpgrade(): void
  connected: boolean
}): ReactNode {
  // Focus mode hides tool calls and thinking, so their own switches wait for it to turn off.
  const hidden = view.focusMode && (entry.id === 'toolDetails' || entry.id === 'thinkingDetails')
  const toggle = ({ key }: { key: Toggle }) => (
    <SettingStack >
      <Switch
        label={entry.label}
        quiet
        checked={view[key]}
        disabled={hidden}
        onChange={({ value }) => save({ patch: { [key]: value } })}
      />
      {hidden && <Help text="Focus mode is on, so these stay hidden; turn it off to use this." />}
    </SettingStack>
  )
  const slideTo = ({ key }: { key: string }) => ({ value }: { value?: number }) => slide({
    key,
    value,
  })

  switch (entry.id) {
    case 'notifications':
      return <NotificationSettings command={command} connected={connected} />
    case 'voice':
      return <VoiceSettingsEditor key={`${settings.voice.serverUrl}:${settings.voice.model}`} value={settings.voice} save={save} />

    case 'theme':
      return (
        <Segmented
          label="Theme"
          value={view.theme}
          options={THEMES}
          onChange={({ value }) => save({ patch: { theme: value } })}
        />
      )
    case 'fontSize':
    case 'chatFontSize':
    case 'codeFontSize':
      return (
        <TextSize
          id={entry.id}
          label={entry.label}
          view={view}
          save={save}
          slide={slide}
        />
      )
    case 'defaultTitanWidth':
      return (
        <NumberField
          label={entry.label}
          value={view.defaultTitanWidth}
          min={VIEW_SIZE_LIMITS.titanWidth.min}
          max={WIDTH_MAX}
          step={1}
          slider={{
            max: WIDTH_SLIDER_MAX,
            initial: DEFAULT_VIEW.defaultTitanWidth,
            unit: 'px',
          }}
          onChange={({ value }) => save({ patch: { defaultTitanWidth: value } })}
          onSlide={slideTo({ key: 'defaultTitanWidth' })}
        />
      )
    case 'resetWidths':
      return <ResetWidths command={command} notify={notify} />
    case 'focusMode':
    case 'toolDetails':
    case 'thinkingDetails':
      return toggle({ key: entry.id })
    case 'doneAfterHours':
      return <HideDone hours={settings.doneAfterHours} save={save} slide={slideTo({ key: 'doneAfterHours' })} />
    case 'logDays':
      return (
        <NumberField
          label="Days kept"
          value={settings.logDays}
          min={1}
          max={MAX_LOG_DAYS}
          step={1}
          slider={{
            max: LOG_DAYS_SLIDER_MAX,
            initial: DEFAULT_LOG_DAYS,
            unit: 'd',
          }}
          onChange={({ value }) => save({ patch: { logDays: value } })}
          onSlide={slideTo({ key: 'logDays' })}
        />
      )
    case 'quotaWarningPercent':
      return (
        <NumberField
          label="Percent remaining"
          value={settings.quotaWarningPercent}
          min={0}
          max={MAX_QUOTA_WARNING_PERCENT}
          step={1}
          slider={{
            max: MAX_QUOTA_WARNING_PERCENT,
            initial: DEFAULT_SETTINGS.quotaWarningPercent,
            unit: '%',
          }}
          onChange={({ value }) => save({ patch: { quotaWarningPercent: value } })}
          onSlide={slideTo({ key: 'quotaWarningPercent' })}
        />
      )
    case 'logMaxMB':
      return (
        <NumberField
          label="Megabytes"
          value={settings.logMaxMB}
          min={1}
          max={MAX_LOG_MB}
          step={LOG_SIZE_STEP}
          slider={{
            max: LOG_SIZE_SLIDER_MAX,
            initial: DEFAULT_LOG_MAX_MB,
            unit: 'MB',
          }}
          onChange={({ value }) => save({ patch: { logMaxMB: value } })}
          onSlide={slideTo({ key: 'logMaxMB' })}
        />
      )
    case 'desktopRefreshOnUpgrade':
    case 'desktopUpdates':
    case 'desktopStopOnQuit':
      return (
        <Switch
          label={entry.label}
          quiet
          checked={settings[entry.id]}
          onChange={({ value }) => save({ patch: { [entry.id]: value } })}
        />
      )
    case 'logs':
    case 'desktopUpdateChannel':
    case 'upgradeChannel':
      return (
        <Segmented
          label={entry.label}
          value={settings[entry.id]}
          options={entry.options}
          onChange={({ value }) => save({ patch: { [entry.id]: value } })}
        />
      )
    case 'enterWhileWorking':
      return (
        <Segmented
          label={entry.label}
          value={settings.enterWhileWorking}
          options={SEND_WAY_OPTIONS}
          onChange={({ value }) => save({ patch: { enterWhileWorking: value } })}
        />
      )
    case 'remoteAccess':
      return (
        <RemoteAccess
          command={command}
          connected={connected}
          allowedHosts={settings.allowedHosts}
          notify={notify}
        />
      )
    case 'allowedHosts':
      return <AllowedHosts settings={settings} save={save} connected={connected} />
    case 'neverOpen':
      return <NeverOpen settings={settings} save={save} connected={connected} />
    case 'agentProfiles':
      return (
        <BrowserProfile
          settings={settings}
          save={save}
          command={command}
          connected={connected}
        />
      )
    case 'models':
      return (
        <ModelsSettings
          command={command}
          connected={connected}
          settings={settings}
          saveHelper={saveHelper}
          notify={notify}
          addProvider={accountSetup}
        />
      )
    case 'version':
      return <About upgrade={upgrade} startUpgrade={startUpgrade} />
    default:
      return null
  }
}

const TITAN_MATCHES: SettingsMatch[] = SETTINGS_ENTRIES
  .filter(({ id }) => id === 'titanList')
  .map(entry => ({
    entry,
    terms: [],
  }))

function Empty({
  query,
  search,
  clear,
}: {
  query: string
  search({ query }: { query: string }): void
  clear(): void
}) {
  return (
    <div className="settings-empty px-2.5 py-10 text-center text-ui text-muted [&>h3]:mx-0 [&>h3]:mt-0 [&>h3]:mb-1.5 [&>h3]:text-pane [&>h3]:text-ink" role="status">
      <h3>No setting matches “{query}”</h3>
      <p>Search looks at names, descriptions, values and related words.</p>
      <ChipList className="my-2.5 justify-center">
        {SUGGESTIONS.map(word => (
          <ChipButton key={word} onClick={() => search({ query: word })}>{word}</ChipButton>
        ))}
      </ChipList>
      <Button variant="surface" onClick={clear}>Clear search</Button>
    </div>
  )
}

export function SettingsPage({
  titans,
  createTitan,
  workspaces,
  memory,
  commandFor,
  leaveTitan,
  openCard,
  state,
  ready,
  connected,
  view,
  save,
  command,
  notify,
  upgrade,
  startUpgrade,
  initialQuery = '',
  accountSetup,
  section,
  openSection,
  asJson,
  showAsJson,
}: Saving & {
  titans: TitanSummary[]
  createTitan: CreateTitan
  workspaces: TitanWorkspace[]
  memory: MemoryFile[]
  commandFor({ id }: { id: string }): Command
  leaveTitan({
    id,
    next,
  }: {
    id: string
    next: string
  }): void
  openCard({
    titanId,
    id,
  }: {
    titanId: string
    id: string
  }): void
  state: TitanState
  ready: boolean
  connected: boolean
  command: Command
  notify({ text }: { text: string }): void
  upgrade?: UpgradeStatus
  startUpgrade(): void
  // The search the page opens with, such as a setting the Oracle sent here.
  initialQuery?: string
  accountSetup?: AgentConfig['harness']
  section: string
  openSection({ id }: { id: string }): void
  asJson: boolean
  showAsJson({ json }: { json: boolean }): void
}) {
  const search = useRef<HTMLTextAreaElement>(null)
  const [
    resettingAll,
    toggleResettingAll,
    closeResettingAll,
  ] = useDisclosure({ initial: false })
  const [
    query,
    setQuery,
  ] = useState(initialQuery)
  const [
    live,
    setLive,
  ] = useState<Record<string, unknown>>({})
  const settings = useSharedSettings({ titanId: state.config?.id }) ?? DEFAULT_SETTINGS
  const limits = usePageTitans()

  const saveHelper = helperForEveryTitan({
    titanIds: titans.map(titan => titan.id),
    commandFor,
    notify,
  })

  // Previews draw what a slider shows while it moves, before the value saves.
  const shownView = patchView({
    state,
    settings: {
      ...view,
      ...settings,
    },
    input: Object.fromEntries(Object.entries(live).filter(([key]) => key in DEFAULT_VIEW)),
  })
  const shownSettings = {
    ...settings,
    ...live,
  } as Settings
  const changed = changedIds({
    view,
    settings,
  })
  const searching = query.trim() !== ''
  const projects = usePageProjects()
  const found = searchSettings({ query })
  const names = searching && titansHaveName({
    titans,
    projects,
    files: memory,
    query,
  }) ? query : ''
  const matches = names && found.every(({ entry }) => entry.id !== 'titanList')
    ? [
      ...TITAN_MATCHES,
      ...found,
    ]
    : found

  const slide: Slide = ({
    key,
    value,
  }) => setLive(current => {
    const rest = Object.fromEntries(Object.entries(current).filter(([name]) => name !== key))

    return value === undefined ? rest : {
      ...rest,
      [key]: value,
    }
  })

  const sectionId = MOVED_SECTIONS[section] ?? section
  const linkedSection = SETTINGS_SECTIONS.find(item => item.id === sectionId)
  const [current] = useState(() => linkedSection?.id ?? rememberedSection())
  useLayoutEffect(
    () => {
      if (linkedSection) {
        rememberSection({ section: linkedSection.id })
      }
    },
    [linkedSection],
  )

  if (!ready) {
    return (
      <SettingsFrame>
        <p role="status" className="muted">Waiting for connection…</p>
      </SettingsFrame>
    )
  }

  const matchCount = searching ? `${matches.length} match${matches.length === 1 ? '' : 'es'}` : undefined
  const bySection = Map.groupBy(
    matches,
    ({ entry }) => entry.section,
  )
  const listsTitans = matches.some(({ entry }) => entry.id === 'titanList')
  const sections = SETTINGS_SECTIONS
    .filter(item => (searching || item.id === current) && bySection.has(item.id))

  const choose = ({ id }: { id: string }) => {
    setQuery('')
    openSection({ id })
  }

  const back = () => {
    setQuery('')
    showAsJson({ json: false })

    if (section) {
      openSection({ id: '' })
    }
  }

  return (
    <SettingsLayout
      section={asJson ? 'json' : section}
      searching={searching}
      titleAction={(
        <Segmented
          label="Show settings as"
          value={asJson ? 'json' : 'visual'}
          options={FORMS}
          onChange={({ value }) => showAsJson({ json: value === 'json' })}
        />
      )}
      back={back}
      sidebar={(
        <>
          <SearchBar
            label="Search settings"
            query={query}
            setQuery={({ query }) => setQuery(query)}
            count={matchCount}
            placeholder="Search settings"
            inputRef={search}
            onKeyDown={({ event }) => {
              if (event.key === 'Escape' && searching) {
                event.preventDefault()
                setQuery('')
              }
            }}
          />
          <nav className="flex flex-col gap-0.5 max-phone:data-searching:hidden" data-searching={searching || undefined} aria-label="Settings sections">
            {SETTINGS_SECTIONS.map(item => (
              <SidebarItem
                key={item.id}
                id={item.id}
                label={item.label}
                icon={item.icon}
                count={searching ? bySection.get(item.id)?.length : undefined}
                current={!searching && current === item.id}
                choose={choose}
              />
            ))}
            {changed.size > 0 && (
              <SidebarItem
                id="reset-all"
                label="Reset all"
                icon="reset"
                count={changed.size}
                current={false}
                choose={toggleResettingAll}
              />
            )}
          </nav>
        </>
      )}
    >
      {asJson && (
        <SettingsJson
          command={command}
          connected={connected}
          sectionKeys={keysInText({ section: sectionId })}
        />
      )}
      {!asJson && sections.map(item => (
        <SettingsSection
          key={item.id}
          id={item.id}
          label={item.label}
          icon={item.icon}
          note={'note' in item ? item.note : undefined}
          action={item.id === TITANS_SECTION && (
            <NewTitanMenu
              titans={titans}
              connected={connected}
              command={command}
              createTitan={createTitan}
              notify={notify}
            />
          )}
        >
          <SettingsRows className={item.id === TITANS_SECTION ? BARE_ROWS : undefined}>
            {bySection.get(item.id)?.map(match => {
              if (match.entry.id === 'reviewMinutes' && listsTitans) {
                return null
              }

              if (match.entry.id === 'titanList' || match.entry.id === 'reviewMinutes') {
                return (
                  <TitansSettings
                    key={match.entry.id}
                    query={names}
                    titans={titans}
                    limits={limits}
                    workspaces={workspaces}
                    hidden={settings.hiddenTitans}
                    memory={memory}
                    accountLabels={state.accountLabels ?? {}}
                    command={command}
                    commandFor={commandFor}
                    leaveTitan={leaveTitan}
                    openCard={openCard}
                    save={save}
                    notify={notify}
                    connected={connected}
                  />
                )
              }

              const control = match.entry.id === 'computerUse' ? (
                <ComputerUseSettings
                  titans={titans}
                  command={command}
                  commandFor={commandFor}
                  connected={connected}
                  notify={notify}
                />
              ) : (
                <SettingControl
                  saveHelper={saveHelper}
                  entry={match.entry}
                  state={state}
                  view={view}
                  save={save}
                  slide={slide}
                  command={command}
                  notify={notify}
                  upgrade={upgrade}
                  startUpgrade={startUpgrade}
                  settings={settings}
                  connected={connected}
                  accountSetup={accountSetup}
                />
              )

              if ([
                'models',
                'voice',
              ].includes(match.entry.id)) {
                return <div key={match.entry.id} className={WIDE_SETTING}>{control}</div>
              }

              return (
                <SettingRow
                  key={match.entry.id}
                  icon={match.entry.icon}
                  label={match.entry.label}
                  description={match.entry.description}
                  terms={match.terms}
                  changed={changed.has(match.entry.id)}
                  reset={() => save({
                    patch: resetPatch({
                      id: match.entry.id,
                      view,
                      settings,
                    }),
                  })}
                  resetTo={resetTo({ id: match.entry.id })}
                  preview={SETTING_PREVIEWS.has(match.entry.id) && (
                    <SettingPreview
                      entry={match.entry}
                      state={state}
                      view={shownView}
                      save={save}
                      settings={shownSettings}
                    />
                  )}
                >
                  {control}
                </SettingRow>
              )
            })}
          </SettingsRows>
        </SettingsSection>
      ))}
      {resettingAll && (
        <ConfirmDialog
          title="Reset all settings?"
          confirm="Reset all"
          onConfirm={() => save({
            patch: Object.assign(
              {},
              ...[...changed].map(id => resetPatch({
                id,
                view,
                settings,
              })),
            ),
          })}
          close={closeResettingAll}
        >
          {changed.size === 1 ? 'One setting will return to its default.' : `${changed.size} settings will return to their defaults.`}
        </ConfirmDialog>
      )}
      {!asJson && !sections.length && (
        <Empty
          query={query}
          search={({ query }) => setQuery(query)}
          clear={() => {
            setQuery('')
            search.current?.focus()
          }}
        />
      )}
    </SettingsLayout>
  )
}

function rememberedSection() {
  const saved = lastSection() ?? ''

  const id = MOVED_SECTIONS[saved] ?? saved

  return SETTINGS_SECTIONS.find(item => item.id === id)?.id ?? TITANS_SECTION
}

function SidebarItem({
  id,
  label,
  icon,
  count,
  current,
  choose,
}: {
  id: string
  label: string
  icon: string
  count?: number
  current: boolean
  choose({ id }: { id: string }): void
}) {
  return (
    <Button
      aria-current={current || undefined}
      className="gap-2.5 border-0 px-2.5 py-2 text-left text-muted hover:text-ink aria-[current]:bg-gold-wash aria-[current]:text-gold max-phone:aria-[current]:bg-transparent max-phone:aria-[current]:text-muted"
      onClick={() => choose({ id })}
    >
      <Icon name={icon} size={ICON_SIZE.control} />
      <span className="flex-1">{label}</span>
      {count ? <span className="font-bold text-gold">{count}</span> : null}
    </Button>
  )
}
