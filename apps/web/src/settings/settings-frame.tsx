import type { ComponentProps, ReactNode } from 'react'
import { ICON_SIZE, Icon } from '#web-shared/icons.tsx'

export function SettingsFrame({
  title = 'Settings',
  children,
  ...props
}: ComponentProps<'section'> & { title?: string }) {
  return (
    <section {...props} className="settings-page min-h-0 flex-1 scroll-pt-settings-scroll overflow-y-auto px-settings pb-30 text-ui leading-normal agent-controls settings-columns" aria-label={title}>
      <header className="settings-head pt-7 pb-1.5 text-center"><h1 className="m-0 font-brand text-pane font-bold" data-settings-heading tabIndex={-1}>{title}</h1></header>
      {children}
    </section>
  )
}

export function SettingsSection({
  id,
  label,
  icon,
  note,
  action,
  children,
}: {
  id: string
  label: string
  icon: string
  note?: string
  action?: ReactNode
  children: ReactNode
}) {
  return (
    <section id={`settings-${id}`} aria-label={label} className="settings-section mt-7 scroll-mt-2 [&>.settings-section-head+.settings-rows]:mt-2.5">
      <div className="settings-section-head mb-0.5 flex items-center gap-2.25">
        <h2 className="m-0 flex flex-1 items-center gap-2.25 font-brand text-settings-section font-bold">
          <span className="settings-section-icon grid size-7 place-items-center rounded-control border border-gold-line bg-gold-wash text-gold"><Icon name={icon} size={ICON_SIZE.control} /></span>{label}
        </h2>
        {action}
      </div>
      {note !== undefined && <p className="settings-section-note mx-0 mt-0.5 mb-2.5 text-ui text-muted">{note}</p>}
      {children}
    </section>
  )
}
