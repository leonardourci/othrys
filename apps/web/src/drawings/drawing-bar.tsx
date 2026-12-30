import type { MadeFor, Scheme, Width } from '#drawings/model.ts'
import { shortcutLabel } from '#web-shared/shortcuts.ts'
import { IconButton } from '#web-shared/ui/icon-button.tsx'
import { Segmented, type SegmentedOption } from '#web-shared/ui/segmented.tsx'
import { Tooltip } from '#web-shared/ui/tooltip.tsx'

type Mode = 'play' | 'comment'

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

const MADE_ONLY = {
  computer: 'for a computer',
  phone: 'for a phone',
  light: 'in light',
  dark: 'in dark',
}

const withReasons = ({
  options,
  only,
}: {
  options: SegmentedOption[]
  only?: Width | Scheme
}) => options.map(option => only && option.value !== only ? {
  ...option,
  blocked: `Your agent made this drawing ${MADE_ONLY[only]} only. Want a ${option.label.toLowerCase()} version? Ask your agent for one, and this button turns on.`,
} : option)

export const shownScheme = (): Scheme =>
  getComputedStyle(document.documentElement).colorScheme === 'dark' ? 'dark' : 'light'

export const madeFor = ({
  base,
  version,
}: {
  base: Base
  version: MadeFor
}): Base => ({
  ...base,
  width: version.onlyOn ?? base.width,
  scheme: version.onlyIn ?? base.scheme,
})

export function StartOverButton({ startOver }: { startOver(): void }) {
  return (
    <Tooltip asChild content="Start over">
      <IconButton icon="reset" label="Start drawing over" onClick={startOver} />
    </Tooltip>
  )
}

export function DrawingBar({
  base,
  version,
  change,
}: {
  base: Base
  version: MadeFor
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
        options={withReasons({
          options: WIDTHS,
          only: version.onlyOn,
        })}
        iconsOnPhone
        onChange={({ value }) => change({ base: { width: value as Width } })}
      />
      <Segmented
        label="Light or dark"
        value={base.scheme}
        options={withReasons({
          options: SCHEMES,
          only: version.onlyIn,
        })}
        iconsOnPhone
        onChange={({ value }) => change({ base: { scheme: value as Scheme } })}
      />
    </>
  )
}
