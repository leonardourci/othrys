import { SettingStack } from '#web-shared/ui/setting-row.tsx'
import { type DoneAfterHours } from '#settings/model.ts'
import { DEFAULT_REVIEW_MINUTES, MAX_TIMER_MINUTES } from '#settings/settings.ts'
import { DEFAULT_DONE_HOURS, MAX_DONE_HOURS } from '#tasks/retention-rules.ts'
import { NumberField, Switch } from '#web-shared/ui/controls.tsx'
import { ICON_SIZE, Icon } from '#web-shared/icons.tsx'

// The sliders cover a week of Done and two hours of review; the fields take up to the limits.
const DONE_SLIDER_MAX = 168
const REVIEW_SLIDER_MAX = 120

export type Save = ({ patch }: { patch: Record<string, unknown> }) => Promise<boolean>
// Reports a slider's value while it moves, so the preview beside it follows.
type Slide = ({ value }: { value?: number }) => void

export function Help({ text }: { text: string }) {
  return <p className="setting-help mx-0 mt-2 mb-0 flex items-start gap-1.5 text-meta text-muted [&_svg]:mt-0.5 [&_svg]:shrink-0 [&_svg]:text-blue"><Icon name="about" size={ICON_SIZE.inline} />{text}</p>
}

const doneHelp = ({ hours }: { hours: DoneAfterHours }) => {
  if (hours === 'off') {
    return 'Off: Done cards stay on the Titan until you hide them yourself.'
  }

  return hours === 0
    ? '0 hours: a card leaves the Titan as soon as it lands in Done. It stays in History and the Oracle, and task unhide brings it back.'
    : `A card leaves the Titan after ${hours} h in Done. It stays in History and the Oracle, and task unhide brings it back. 0 hides it right away.`
}

export function HideDone({
  hours,
  save,
  slide,
}: {
  hours: DoneAfterHours
  save: Save
  slide: Slide
}) {
  return (
    <SettingStack >
      <Switch
        label="Hide Done cards"
        caption="Hide them"
        checked={hours !== 'off'}
        onChange={({ value }) => save({ patch: { doneAfterHours: value ? DEFAULT_DONE_HOURS : 'off' } })}
      />
      {hours !== 'off' && (
        <NumberField
          label="Hours in Done"
          value={hours}
          min={0}
          max={MAX_DONE_HOURS}
          step={1}
          slider={{
            max: DONE_SLIDER_MAX,
            initial: DEFAULT_DONE_HOURS,
            unit: 'h',
          }}
          onChange={({ value }) => save({ patch: { doneAfterHours: value } })}
          onSlide={slide}
        />
      )}
      <Help text={doneHelp({ hours })} />
    </SettingStack>
  )
}

export function ReviewCadence({
  minutes,
  save,
  slide,
}: {
  minutes: number
  save: Save
  slide: Slide
}) {
  return (
    <SettingStack >
      <NumberField
        label="Recheck interval"
        value={minutes}
        min={0}
        max={MAX_TIMER_MINUTES}
        step={5}
        slider={{
          max: REVIEW_SLIDER_MAX,
          initial: DEFAULT_REVIEW_MINUTES,
          unit: 'min',
        }}
        onChange={({ value }) => save({ patch: { reviewMinutes: value } })}
        onSlide={slide}
      />
      <Help text="0 turns off repeat rechecks and rechecks of waits without a deadline." />
    </SettingStack>
  )
}
