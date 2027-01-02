import { activateDisclosure, useDisclosure } from '#web-shared/ui/disclosure.ts'
import { IconButton } from '#web-shared/ui/icon-button.tsx'
import { ICON_SIZE, Icon } from '#web-shared/icons.tsx'
import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { motion } from 'motion/react'
import { AboveModalCard } from '#web-shared/ui/modal-card.ts'
import type { TitanSummary } from '#connection/server-titans.ts'
import { BottomSheet } from '#web-shared/ui/bottom-sheet.tsx'
import { useTouch } from '#web-shared/screen.ts'
import { NavChip } from './nav-chip.tsx'
import type { NavigationSheet } from '#web-titan/titan-bar.tsx'
import { TitanLabel } from '#web-titan/titan-title.tsx'
import { HypnosButton } from '#web-hypnos/button.tsx'
import { UsageButton } from '#web-accounts/usage-button.tsx'
import { shortcutLabel } from '#web-shared/shortcuts.ts'

const NAV_REVEAL_EDGE = 4
const SETTINGS_SHORTCUT_LABEL = shortcutLabel({ id: 'settings' })
const BAR = 'topbar visible fixed inset-x-0 top-0 z-70 flex h-bar-height items-center gap-3 border-b border-line bg-background window-controls-gutter pt-safe-top max-phone:gap-1.5'

function useTopEdgePeek({ enabled }: { enabled: boolean }) {
  const [
    peeking,
    setPeeking,
  ] = useState(false)
  useEffect(
    () => {
      if (!enabled) {
        setPeeking(false)

        return
      }

      const move = (event: PointerEvent) => {
        if (event.pointerType !== 'mouse') {
          return
        }

        const overBar = event.target instanceof Element && !!event.target.closest('.topbar')
        setPeeking(event.clientY <= NAV_REVEAL_EDGE || overBar)
      }

      window.addEventListener(
        'pointermove',
        move,
        { passive: true },
      )

      return () => window.removeEventListener(
        'pointermove',
        move,
      )
    },
    [enabled],
  )

  return peeking
}

function Brand() {
  return <div className="brand flex shrink-0 items-center gap-2 text-pane font-bold text-gold max-phone:[&>span]:hidden"><Icon name="othrys" size={ICON_SIZE.brand} /><span>othrys</span></div>
}

export function Panel({
  shown,
  news,
  schedules,
  page,
  navigate,
  oracle,
  phone,
  hidden,
  reveal,
  titan,
  waiting,
  sheet,
  bar,
}: {
  shown: boolean
  news: ReactNode
  schedules: ReactNode
  page: string
  navigate({ page }: { page: 'titan' | 'settings' }): void
  oracle: ReactNode
  phone: boolean
  hidden: boolean
  reveal(): void
  titan?: TitanSummary
  waiting: number
  sheet({ close }: { close(): void }): ReactNode
  bar({ navigation }: { navigation: NavigationSheet }): ReactNode
}) {
  const peeking = useTopEdgePeek({ enabled: shown && hidden && !phone })
  const [
    sheetOpen,
    toggleSheetOpen,
    closeSheetOpen,
  ] = useDisclosure({ initial: false })
  const sheetId = useId()
  const sheetOpener = useRef<HTMLElement | null>(null)

  const toggleSheet = ({ opener }: { opener: HTMLElement }) => {
    sheetOpener.current = opener
    toggleSheetOpen()
  }

  const compact = hidden && (phone || !peeking)
  const touch = useTouch()
  const navOverlay = hidden && !phone && !touch
  useEffect(
    closeSheetOpen,
    [
      shown,
      phone,
      compact,
    ],
  )
  useLayoutEffect(
    () => {
      if (!shown) {
        return
      }

      document.documentElement.toggleAttribute(
        'data-nav-hidden',
        hidden,
      )
      document.documentElement.toggleAttribute(
        'data-nav-overlay',
        navOverlay,
      )
    },
    [
      shown,
      hidden,
      navOverlay,
    ],
  )

  if (!shown) {
    return null
  }

  const settings = page === 'settings'
  const settingsLabel = settings ? 'Close Settings' : 'Settings'
  const navigation = ({
    onlyWhenTitansHidden,
  }: { onlyWhenTitansHidden: boolean }): NavigationSheet => ({
    id: sheetId,
    open: toggleSheet,
    expanded: sheetOpen,
    onlyWhenTitansHidden,
  })
  const navigationSheet = sheetOpen && (
    <BottomSheet
      id={sheetId}
      label="Navigation"
      opener={sheetOpener}
      close={closeSheetOpen}
    >
      {sheet}
    </BottomSheet>
  )
  const titanLabel = titan && (
    <TitanLabel name={titan.name} icon={titan.icon} size={ICON_SIZE.control} />
  )
  const mainPages = (
    <nav className="ml-auto flex flex-none items-center gap-1.5 max-phone:gap-0" aria-label="Main pages">
      {news}
      {schedules}
      <UsageButton />
      <HypnosButton />
      {oracle}
      <IconButton
        label={settingsLabel}
        title={`${settingsLabel} ${SETTINGS_SHORTCUT_LABEL}`}
        aria-pressed={settings}
        onClick={() => activateDisclosure({
          open: settings,
          show: () => navigate({ page: 'settings' }),
          hide: () => navigate({ page: 'titan' }),
        })}
        icon={settings ? 'close' : 'settings'}
      />
    </nav>
  )

  if (compact && !phone) {
    return touch ? (
      <AboveModalCard>
        <NavChip label={titanLabel} waiting={waiting} reveal={reveal} />
      </AboveModalCard>
    ) : null
  }

  if (compact) {
    return (
      <AboveModalCard>
        <header className={`${BAR} phone-header`} aria-label="Othrys navigation">
          {settings ? (
            <IconButton
              className="phone-titan min-h-11 min-w-11"
              label="Open navigation"
              aria-haspopup="dialog"
              aria-expanded={sheetOpen}
              aria-controls={sheetId}
              icon="chevron_down"
              onClick={({ currentTarget }) => {
                currentTarget.focus({ preventScroll: true })
                toggleSheet({ opener: currentTarget })
              }}
            />
          ) : bar({ navigation: navigation({ onlyWhenTitansHidden: false }) })}
          {mainPages}
        </header>
        {navigationSheet}
      </AboveModalCard>
    )
  }

  return (
    <AboveModalCard>
      <motion.header
        layoutScroll
        className={BAR}
        aria-label="Othrys navigation"
      >
        <Brand />
        {bar({ navigation: navigation({ onlyWhenTitansHidden: !phone }) })}
        {mainPages}
      </motion.header>
      {navigationSheet}
    </AboveModalCard>
  )
}
