import type { ComponentProps } from 'react'
import { IconButton } from './icon-button.tsx'
import { useBusy } from './controls.tsx'

export function RefreshButton({
  refresh,
  refreshing = false,
  disabled,
  className = '',
  ...props
}: Omit<ComponentProps<typeof IconButton>, 'icon' | 'onClick'> & {
  refresh(): unknown
  refreshing?: boolean
}) {
  const [
    busy,
    run,
  ] = useBusy()
  const active = busy || refreshing
  const spin = active ? '[&>svg]:animate-spin motion-reduce:[&>svg]:animate-none' : ''

  return (
    <IconButton
      {...props}
      icon="reset"
      disabled={disabled}
      aria-busy={active}
      aria-disabled={disabled || active}
      className={`${className} ${spin}`}
      onClick={active ? undefined : () => run({ save: refresh })}
    />
  )
}
