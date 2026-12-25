import type { ReactNode } from 'react'

export const polisAnchor = ({ polis }: { polis: string }) => `polis-${polis}`

export function PolisSection({
  id,
  name,
  tone = 'polis-slate',
  icon,
  title = name,
  children,
}: {
  id?: string
  name: string
  tone?: string
  icon: ReactNode
  title?: ReactNode
  children: ReactNode
}) {
  return (
    <section id={id} aria-label={name} className={`mt-4 overflow-hidden rounded-card border border-line bg-surface ${tone}`}>
      <header className="flex items-center gap-2.5 border-b border-line bg-polis/7 px-4 py-2.5">
        <span className="grid size-7.5 place-items-center text-polis">{icon}</span>
        <h3 className="m-0 flex min-w-0 flex-1 items-center font-brand text-pane font-bold">{title}</h3>
      </header>
      <dl className="m-0 [&>:first-child]:border-t-0">{children}</dl>
    </section>
  )
}

export function PolisRow({
  label,
  children,
}: {
  label: ReactNode
  children: ReactNode
}) {
  return (
    <div className="flex gap-4 border-t border-subtle px-4 py-3 max-phone:flex-col max-phone:gap-1.5">
      <dt className="flex min-h-7.5 w-32 shrink-0 items-center self-start text-muted max-phone:min-h-0">{label}</dt>
      <dd className="m-0 flex min-h-7.5 min-w-0 flex-1 items-center [&>*]:min-w-0">{children}</dd>
    </div>
  )
}
