import type { ComponentProps } from 'react'

export function FoldContent({
  open,
  keep = false,
  as: Surface = 'div',
  className = '',
  children,
  ...props
}: Omit<ComponentProps<'div'>, 'hidden'> & {
  open: boolean
  // Keeps the folded content mounted, hidden, for something inside that must outlive the fold.
  keep?: boolean
  as?: 'div' | 'main'
}) {
  return (
    <Surface
      {...props}
      data-fold-open={open}
      hidden={!open}
      className={`[&[hidden]]:hidden ${className}`}
    >{open || keep ? children : null}
    </Surface>
  )
}
