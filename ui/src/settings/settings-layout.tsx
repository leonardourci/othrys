import type { ComponentProps, ReactNode } from 'react'
import { ICON_SIZE, Icon } from '#web-shared/icons.tsx'

export function SettingsLayout({
  title = 'Settings',
  sidebar,
  chosen,
  back,
  children,
  ...props
}: Omit<ComponentProps<'section'>, 'title'> & {
  title?: string
  sidebar?: ReactNode
  // True when the link names a section; on a phone that swaps the section list for the section.
  chosen: boolean
  back?(): void
}) {
  return (
    <section {...props} className="settings-page flex min-h-0 w-full flex-1 gap-8 px-settings-wide text-ui leading-normal agent-controls settings-columns max-phone:gap-0 max-phone:px-5" aria-label={title}>
      <aside className="settings-sidebar flex w-64 shrink-0 flex-col gap-3 overflow-y-auto pt-7 pb-6 max-phone:w-full max-phone:data-chosen:hidden" data-chosen={chosen || undefined}>
        <h1 className="m-0 font-brand text-pane font-bold" data-settings-heading tabIndex={-1}>{title}</h1>
        {sidebar}
      </aside>
      <div className="settings-content min-w-0 flex-1 overflow-y-auto pb-30 max-phone:hidden max-phone:data-chosen:block" data-chosen={chosen || undefined}>
        {back && (
          <button
            type="button"
            aria-label="Back to Settings"
            className="mt-5 hidden items-center gap-1.5 border-0 bg-transparent p-0 text-ui text-muted max-phone:inline-flex"
            onClick={back}
          >
            <Icon name="arrow_left" size={ICON_SIZE.control} />Settings
          </button>
        )}
        {children}
      </div>
    </section>
  )
}
