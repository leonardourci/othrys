import { disclosureValue } from '#web-shared/ui/disclosure.ts'
import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { viewFor } from '#preferences/view.ts'
import { pickView } from '#settings/settings.ts'
import type { Harness } from '#agents/providers.ts'
import type { useTitan } from '#web-connection/connection.ts'
import { ProfileSurface } from '#web-app/profile-surface.tsx'
import { useSaveView } from '#web-preferences/save-view.ts'
import { focusElement } from '#web-shared/ui/focus.ts'
import { runtimeStyle } from '#web-shared/ui/runtime-style.ts'
import { useShortcut } from '#web-shared/shortcuts.ts'
import { useStartUpgrade } from '#web-upgrade/start-upgrade.ts'
import { ACCOUNT_SETTINGS } from '#web-accounts/account-model-picker.tsx'
import { sectionUrl, settingsOrigin, titanInPath } from './section-route.ts'
import { SettingsPage } from './settings-page.tsx'
import { useSharedSettings } from './shared-settings.ts'

type Connection = ReturnType<typeof useTitan>
type Notify = ({ text }: { text: string }) => void

interface Request {
  query: string
  harness?: Harness
}

export function useSettingsPage({
  titan,
  notify,
}: {
  titan: Pick<Connection, 'navigation' | 'navigate'>
  notify: Notify
}) {
  const {
    navigation,
    navigate,
  } = titan
  const shown = navigation.page === 'settings'
  const [
    request,
    setRequest,
  ] = useState<Request>({ query: '' })

  const go = ({ url }: { url: string }) => navigate({ url })
    .catch((error: Error) => notify({ text: error.message }))

  const open = ({
    query,
    harness,
  }: Request = { query: '' }) => {
    setRequest({
      query,
      harness,
    })

    if (disclosureValue({
      current: shown && request.query === query,
      opened: true,
      closed: false,
    })) {
      void go({ url: sectionUrl({ section: '' }) })
    } else {
      close()
    }
  }

  const close = () => {
    const origin = settingsOrigin()
    const originTitan = titanInPath({ pathname: origin ?? '' })
    const originExists = navigation.titans.some(item => item.id === originTitan)

    void go({
      url: origin && originExists ? origin : `/titan/${encodeURIComponent(navigation.titanId)}/`,
    })
  }

  useShortcut({
    id: 'settings',
    enabled: true,
    run: () => open(),
  })
  useEffect(() => {
    const addAccount = (event: Event) => {
      const { harness = 'claude' } = (event as CustomEvent<{ harness?: Harness }>).detail
      open({
        query: 'Accounts',
        harness,
      })
    }

    window.addEventListener(
      ACCOUNT_SETTINGS,
      addAccount,
    )

    return () => window.removeEventListener(
      ACCOUNT_SETTINGS,
      addAccount,
    )
  })

  return {
    shown,
    request,
    open,
    close,
    search({ query }: { query: string }) {
      open({ query })
      requestAnimationFrame(() => focusElement({ selector: '.settings-route .search-bar-input' }))
    },
    openSection({ id }: { id: string }) {
      setRequest({ query: '' })
      void go({ url: sectionUrl({ section: id }) })
    },
  }
}

export function AppSettings({
  titan,
  page,
  notify,
  openCard,
}: {
  titan: Connection
  page: ReturnType<typeof useSettingsPage>
  notify: Notify
  openCard({
    titanId,
    id,
  }: {
    titanId: string
    id: string
  }): void
}) {
  const {
    state,
    command,
    navigation,
  } = titan
  const [
    asJson,
    setAsJson,
  ] = useState(false)
  const [
    ready,
    setReady,
  ] = useState(titan.connected)
  const shared = useSharedSettings()
  const view = viewFor({
    state,
    settings: shared && pickView({ view: shared }),
  })
  const save = useSaveView({
    state,
    command,
    notify,
  })
  const startUpgrade = useStartUpgrade({
    command,
    notify,
  })

  if (titan.connected && !ready) {
    setReady(true)
  }

  return createPortal(
    <div
      className="settings-route fixed inset-x-0 top-topbar-height bottom-0 z-65 flex bg-background [&>.settings-page]:w-full [&>.settings-page]:min-w-0"
      data-ui-surface="settings"
      style={runtimeStyle({
        uiFont: `${view.fontSize}px`,
        chatFont: `${view.chatFontSize}px`,
        codeFont: `${view.codeFontSize}px`,
      })}
    >
      <ProfileSurface name="settings">
        <SettingsPage
          key={`${navigation.section}:${page.request.query}`}
          titans={navigation.titans}
          createTitan={titan.createTitan}
          workspaces={titan.workspaces}
          memory={titan.memory}
          commandFor={titan.commandFor}
          leaveTitan={({
            id,
            next,
          }) => {
            if (navigation.titanId === id) {
              titan.select({ id: next })
            }
          }}
          openCard={openCard}
          initialQuery={page.request.query}
          accountSetup={page.request.harness}
          section={navigation.section}
          openSection={page.openSection}
          asJson={asJson}
          showAsJson={({ json }) => setAsJson(json)}
          state={state}
          ready={ready}
          connected={titan.connected}
          view={view}
          save={save}
          command={command}
          notify={notify}
          upgrade={titan.upgrade}
          startUpgrade={startUpgrade}
        />
      </ProfileSurface>
    </div>,
    document.body,
  )
}
