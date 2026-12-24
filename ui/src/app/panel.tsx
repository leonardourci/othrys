import { IconButton } from '#web-shared/ui/icon-button.tsx'
import { ICON_SIZE, Icon } from '#web-shared/icons.tsx'
import { useEffect, useLayoutEffect, useState, type ReactNode } from 'react'
import { motion } from 'motion/react'
import { createPortal } from 'react-dom'
import type { TitanSummary } from '#core/server-titans.ts'
import { BottomSheet } from '#web-shared/ui/bottom-sheet.tsx'
import { useTouch } from '#web-shared/screen.ts'
import { NavChip } from './nav-chip.tsx'
import type { NavigationSheet } from './polis-bar.tsx'
import { TitanLabel } from '#web-titan/titan-title.tsx'
import { openUsage } from '#web-usage/usage-open.ts'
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

function Brand({ offline }: { offline: boolean }) {
  return <div className="brand flex shrink-0 items-center gap-2 text-pane font-bold text-gold max-phone:[&>span]:hidden"><Icon name="othrys" size={ICON_SIZE.brand} /><span>othrys</span>{offline && <span className="offline font-sans text-meta font-normal tracking-normal text-red" role="status">offline</span>}</div>
}

export function Panel({
  shown,
  connected,
  offline,
  news,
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
  connected: boolean
  offline: boolean
  news: ReactNode
  page: string
  navigate({ page }: { page: string }): void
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
    setSheetOpen,
  ] = useState(false)
  const compact = hidden && (phone || !peeking)
  const touch = useTouch()
  const navOverlay = hidden && !phone && !touch
  // The sheet's opener changes with the header, so a header change closes the sheet.
  useEffect(
    () => setSheetOpen(false),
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
  const memory = page === 'memory'
  const navigation = ({
    onlyWhenTitansHidden,
  }: { onlyWhenTitansHidden: boolean }): NavigationSheet => ({
    open: () => setSheetOpen(true),
    expanded: sheetOpen,
    onlyWhenTitansHidden,
  })
  const navigationSheet = sheetOpen && (
    <BottomSheet label="Navigation" close={() => setSheetOpen(false)}>
      {sheet}
    </BottomSheet>
  )
  const titanLabel = titan && (
    <TitanLabel name={titan.name} icon={titan.icon} size={ICON_SIZE.control} />
  )
  const mainPages = (
    <nav className="ml-auto flex flex-none items-center gap-1.5" aria-label="Main pages">
      {connected && news}
      <IconButton label="Usage" icon="quota" onClick={openUsage} />
      {oracle}
      {!(compact && phone) && (
        <IconButton
          label={memory ? 'Close Memory' : 'Memory'}
          aria-pressed={memory}
          onClick={() => navigate({ page: memory ? 'titan' : 'memory' })}
          icon={memory ? 'close' : 'inscribe'}
        />
      )}
      <IconButton
        label={settingsLabel}
        title={`${settingsLabel} ${SETTINGS_SHORTCUT_LABEL}`}
        aria-pressed={settings}
        onClick={() => navigate({ page: settings ? 'titan' : 'settings' })}
        icon={settings ? 'close' : 'settings'}
      />
    </nav>
  )

  if (compact && !phone) {
    return touch ? createPortal(
      <NavChip label={titanLabel} waiting={waiting} reveal={reveal} />,
      document.body,
    ) : null
  }

  if (compact) {
    return createPortal(
      <>
        <header className={`${BAR} phone-header`} aria-label="Othrys navigation">
          {memory && (
            <IconButton label="Back" icon="chevron_left" onClick={() => navigate({ page: 'titan' })} />
          )}
          {settings ? (
            <IconButton
              className="phone-titan min-h-11 min-w-11"
              label="Open navigation"
              aria-haspopup="dialog"
              aria-expanded={sheetOpen}
              icon="chevron_down"
              onClick={({ currentTarget }) => {
                currentTarget.focus({ preventScroll: true })
                setSheetOpen(true)
              }}
            />
          ) : bar({ navigation: navigation({ onlyWhenTitansHidden: false }) })}
          {offline && <span className="offline text-meta text-red" role="status">offline</span>}
          {mainPages}
        </header>
        {navigationSheet}
      </>,
      document.body,
    )
  }

  return createPortal(
    <>
      <motion.header
        layoutScroll
        className={BAR}
        aria-label="Othrys navigation"
      >
        <Brand offline={offline} />
        {bar({ navigation: navigation({ onlyWhenTitansHidden: true }) })}
        {mainPages}
      </motion.header>
      {navigationSheet}
    </>,
    document.body,
  )
}
