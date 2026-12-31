import { createContext, type ComponentProps, type ReactNode } from 'react'
import { Button } from '#web-shared/ui/controls.tsx'

export const ComposerUsageContext = createContext<ReactNode>(null)

export function ComposerFrame({
  className = '',
  ...props
}: ComponentProps<'form'>) {
  return <form {...props} noValidate className={`composer group/composer relative flex shrink-0 flex-col gap-1 rounded-2xl border border-line bg-composer pt-2.5 pr-2.5 pb-1.5 pl-3 transition-field duration-base focus-within:border-gold-line focus-within:ring-3 focus-within:ring-gold-wash data-[limit-height=true]:max-h-composer-half [&_.select-menu]:max-h-none! [&_.select-menu]:overflow-visible! [.thread>&]:m-0 [.thread>&]:rounded-none [.thread>&]:border-0 [.thread>&]:px-2.5 [.thread>&]:py-1 ${className}`} />
}

export function ComposerBar({
  className = '',
  ...props
}: ComponentProps<'div'>) {
  return <div {...props} className={`composer-bar flex min-h-(--spacing-composer-control) shrink-0 items-center gap-(--composer-control-gap) has-[[data-own-line]]:flex-wrap [&_.account-model-label]:leading-account-label [&_.account-model-label>small]:text-composer-account [&_.account-model-label>span]:text-meta [&_.account-model-picker>.button>svg:first-child]:text-muted [&_.agent-settings-menu>.button]:max-w-full [&_.agent-settings-menu>.button]:text-meta [&_.agent-settings-menu>.button]:whitespace-nowrap [&_.agent-settings-menu>.button]:text-ink [&_.fast-toggle]:w-(--spacing-composer-control) [&_.fast-toggle]:p-0 [&_.titan-agent-pickers]:gap-(--composer-control-gap) has-[[data-compact]]:[&_.usage-ring]:hidden [&_:is(.titan-agent-pickers_.select>.button,.account-model-picker>.button)]:gap-(--composer-control-gap) [&_:is(.titan-agent-pickers_.select>.button,.account-model-picker>.button)]:px-1.25 [&_:is(.titan-agent-pickers_.select>.button,.account-model-picker>.button)]:py-0 [&_:is(.titan-agent-pickers_.select>.button,.account-model-picker>.button,.fast-toggle)]:h-(--spacing-composer-control) [&_:is(.titan-agent-pickers_.select>.button,.account-model-picker>.button,.fast-toggle)]:min-h-(--spacing-composer-control) has-[[data-own-line]]:[&>.composer-add]:mr-auto has-[[data-own-line]]:[&>.ml-auto]:ml-0 [&>:is([data-own-line],:has([data-own-line]))]:order-first [&>:is([data-own-line],:has([data-own-line]))]:basis-full ${className}`} />
}

export function ComposerAction({
  kind,
  className = '',
  ...props
}: ComponentProps<typeof Button> & { kind: 'send' | 'stop' }) {
  const action = kind === 'send' ? 'composer-send ml-auto' : 'composer-stop border border-line text-ink [&~.composer-send]:ml-0'

  return <Button {...props} className={`size-(--spacing-composer-control) min-h-(--spacing-composer-control) shrink-0 justify-center rounded-full p-0 ${action} ${className}`} />
}

export function ComposerSettings({
  className = '',
  ...props
}: ComponentProps<'div'>) {
  return <div {...props} className={`composer-settings block min-w-0 flex-1 ${className}`} />
}
