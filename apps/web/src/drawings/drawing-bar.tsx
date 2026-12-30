import type { MadeFor, Scheme, Width } from '#drawings/model.ts'
import { shortcutLabel } from '#web-shared/shortcuts.ts'
import { Segmented } from '#web-shared/ui/segmented.tsx'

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
      {!version.onlyOn && (
        <Segmented
          label="Computer or phone"
          value={base.width}
          options={WIDTHS}
          iconsOnPhone
          onChange={({ value }) => change({ base: { width: value as Width } })}
        />
      )}
      {!version.onlyIn && (
        <Segmented
          label="Light or dark"
          value={base.scheme}
          options={SCHEMES}
          iconsOnPhone
          onChange={({ value }) => change({ base: { scheme: value as Scheme } })}
        />
      )}
    </>
  )
}
