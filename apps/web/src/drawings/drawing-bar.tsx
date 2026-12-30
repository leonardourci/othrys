import { shortcutLabel } from '#web-shared/shortcuts.ts'
import { IconButton } from '#web-shared/ui/icon-button.tsx'
import { Segmented } from '#web-shared/ui/segmented.tsx'
import { Tooltip } from '#web-shared/ui/tooltip.tsx'
import type { Scheme } from './drawing-page.tsx'

type Mode = 'play' | 'comment'
type Width = 'computer' | 'phone'

export interface Base {
  mode: Mode
  width: Width
  scheme: Scheme
}

const MODES = [
  {
    value: 'play',
    label: 'Play',
    icon: 'play',
  },
  {
    value: 'comment',
    label: 'Comment',
    icon: 'comment',
    hint: `Comment on or off ${shortcutLabel({ id: 'drawing-comment' })}`,
  },
]
const WIDTHS = [
  {
    value: 'computer',
    label: 'Computer',
    icon: 'client',
  },
  {
    value: 'phone',
    label: 'Phone',
    icon: 'phone',
  },
]
const SCHEMES = [
  {
    value: 'light',
    label: 'Light',
    icon: 'theme-light',
  },
  {
    value: 'dark',
    label: 'Dark',
    icon: 'theme-dark',
  },
]

export const shownScheme = (): Scheme =>
  getComputedStyle(document.documentElement).colorScheme === 'dark' ? 'dark' : 'light'

export function StartOverButton({ startOver }: { startOver(): void }) {
  return (
    <Tooltip asChild content="Start over">
      <IconButton icon="reset" label="Start drawing over" onClick={startOver} />
    </Tooltip>
  )
}

export function DrawingBar({
  base,
  change,
}: {
  base: Base
  change({ base }: { base: Partial<Base> }): void
}) {
  return (
    <>
      <Segmented
        label="Play or comment"
        value={base.mode}
        options={MODES}
        iconsOnPhone
        onChange={({ value }) => change({ base: { mode: value as Mode } })}
      />
      <Segmented
        label="Computer or phone"
        value={base.width}
        options={WIDTHS}
        iconsOnPhone
        onChange={({ value }) => change({ base: { width: value as Width } })}
      />
      <Segmented
        label="Light or dark"
        value={base.scheme}
        options={SCHEMES}
        iconsOnPhone
        onChange={({ value }) => change({ base: { scheme: value as Scheme } })}
      />
    </>
  )
}
