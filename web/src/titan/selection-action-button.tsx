import type { ComponentProps } from 'react'
import { Button } from '#web-shared/ui/controls.tsx'

export function SelectionActionButton({
  act,
  ...props
}: ComponentProps<typeof Button> & { act(): void }) {
  return (
    <Button
      {...props}
      onPointerDown={event => {
        if (event.button === 0) {
          event.preventDefault()
          act()
        }
      }}
      onClick={event => {
        if (event.detail === 0) {
          act()
        }
      }}
    />
  )
}
