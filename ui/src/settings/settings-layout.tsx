import type { ReactNode } from 'react'
import { ICON_SIZE, Icon } from '#web-shared/icons.tsx'
import { Button } from '#web-shared/ui/controls.tsx'

export function SettingsLayout({
  hidden,
  sidebar,
  section,
  searching,
  back,
  children,
}: {
  hidden: boolean
  sidebar: ReactNode
  section: string
  searching: boolean
  back(): void
  children: ReactNode
}) {
  const showContent = Boolean(section) || searching
  const hideSidebar = Boolean(section) && !searching

  return (
    <section hidden={hidden} className="settings-page flex min-h-0 w-full flex-1 gap-8 px-settings-wide text-ui leading-normal agent-controls settings-columns max-phone:flex-col max-phone:gap-0 max-phone:px-5" aria-label="Settings">
      <aside className="settings-sidebar flex w-64 flex-col gap-3 overflow-y-auto pt-7 pb-6 phone:shrink-0 max-phone:w-full max-phone:data-chosen:hidden" data-chosen={hideSidebar || undefined}>
        <h1 className="m-0 font-brand text-pane font-bold" data-settings-heading tabIndex={-1}>Settings</h1>
        {sidebar}
      </aside>
      <div key={section} className="settings-content min-w-0 flex-1 overflow-y-auto pb-30 max-phone:hidden max-phone:data-chosen:block" data-chosen={showContent || undefined}>
        <div className="mt-5 hidden max-phone:block">
          <Button aria-label="Back to Settings" className="p-0 text-muted" onClick={back}>
            <Icon name="arrow_left" size={ICON_SIZE.control} />Settings
          </Button>
        </div>
        {children}
      </div>
    </section>
  )
}
