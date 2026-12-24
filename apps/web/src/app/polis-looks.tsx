import { POLIS_COLORS, POLIS_ICONS } from '#poleis/looks.ts'
import { ICON_SIZE, Icon } from '#web-shared/icons.tsx'
import { Button } from '#web-shared/ui/controls.tsx'
import { IconPicker } from '#web-shared/ui/icon-picker.tsx'
import { polisIconId } from '#web-shared/ui/icons/identity.ts'

export const POLIS_ICON_IDS = POLIS_ICONS.map(icon => polisIconId({ icon }))

export const polisIconOf = ({ id }: { id: string }) =>
  POLIS_ICONS.find(icon => polisIconId({ icon }) === id)

export const polisTone = ({ color }: { color?: string }) =>
  color && POLIS_COLORS.includes(color) ? `polis-${color}` : 'polis-slate'

export interface PolisLook {
  icon?: string
  color?: string
}

// The one command that saves a polis's icon or color.
export const lookCommand = ({
  polis,
  look: {
    icon,
    color,
  },
}: {
  polis: string
  look: PolisLook
}) => ({
  name: 'polis',
  args: [
    '--name',
    polis,
    ...(icon ? [
      '--icon',
      icon,
    ] : [
      '--color',
      color ?? '',
    ]),
    '--event-id',
    crypto.randomUUID(),
  ],
})

function ColorChoice({
  color,
  chosen,
  pick,
}: {
  color: string
  chosen: boolean
  pick(): void
}) {
  const ring = chosen ? 'ring-2 ring-polis ring-offset-2 ring-offset-surface' : ''

  return (
    <Button
      role="radio"
      aria-checked={chosen}
      aria-label={color}
      className={`size-6 min-h-0 rounded-full bg-polis p-0 text-surface enabled:hover:bg-polis ${polisTone({ color })} ${ring}`}
      onClick={pick}
    >{chosen && <Icon name="check" size={ICON_SIZE.badge} />}
    </Button>
  )
}

export function ColorChoices({
  color,
  pick,
}: {
  color?: string
  pick({ color }: { color: string }): void
}) {
  return (
    <div role="radiogroup" aria-label="Color" className="flex items-center gap-2 px-0.5">
      {POLIS_COLORS.map(choice => (
        <ColorChoice
          key={choice}
          color={choice}
          chosen={choice === color}
          pick={() => pick({ color: choice })}
        />
      ))}
    </div>
  )
}

export function PolisLooks({
  name,
  icon,
  color,
  change,
}: {
  name: string
  icon?: string
  color?: string
  change({
    icon,
    color,
  }: {
    icon?: string
    color?: string
  }): void
}) {
  return (
    <span className="flex items-center text-polis [&_.icon-picker>.button]:min-h-0 [&_.icon-picker>.button]:p-0">
      <IconPicker
        label={`Change the icon and color of ${name}`}
        value={polisIconId({ icon: icon ?? POLIS_ICONS[0]! })}
        choices={POLIS_ICON_IDS}
        size={ICON_SIZE.control}
        pick={({ icon: id }) => change({ icon: polisIconOf({ id }) })}
        footer={<ColorChoices color={color} pick={change} />}
      />
    </span>
  )
}
