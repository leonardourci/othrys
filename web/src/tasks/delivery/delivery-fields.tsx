import type { Landing, Merger } from '#tasks/delivery/model.ts'
import { Select } from '#web-shared/ui/controls.tsx'

export interface LandingChoice {
  landing: Landing
  // Unset only while a new project waits for its owner to choose.
  merge?: Merger
}

export const DEFAULT_LANDING: Required<LandingChoice> = {
  landing: 'pr',
  merge: 'owner',
}

const LANDING_OPTIONS = [
  {
    value: 'pr',
    label: 'Pull request',
  },
  {
    value: 'branch',
    label: 'Branch only',
  },
]

const MERGER_OPTIONS = [
  {
    value: 'owner',
    label: 'You',
  },
  {
    value: 'titan',
    label: 'Titan, once checks are green',
  },
  {
    value: 'auto',
    label: 'Othrys by itself, once checks are green',
  },
]

// Othrys merges by itself only pull requests, once their checks are green; a branch has no checks.
const mergers = ({ landing }: { landing: Landing }) =>
  landing === 'branch' ? MERGER_OPTIONS.filter(option => option.value !== 'auto') : MERGER_OPTIONS

export function landingArgs({ choice }: { choice: LandingChoice }): string[] {
  return [
    '--landing',
    choice.landing,
    ...choice.merge ? [
      '--merge',
      choice.merge,
    ] : [],
  ]
}

// Where a project's workers stop: how their work lands, and who merges it.
export function LandingFields({
  name,
  choice,
  disabled,
  onChange,
}: {
  name: string
  choice: LandingChoice
  disabled: boolean
  onChange({ choice }: { choice: LandingChoice }): void
}) {
  return (
    <div className="landing-fields grid grid-cols-label-content items-center gap-x-2.5 gap-y-1.5">
      <span className="small">Work lands as</span>
      <Select
        label={`How work lands for ${name}`}
        value={choice.landing}
        options={LANDING_OPTIONS}
        disabled={disabled}
        onChange={({ value }) => onChange({
          choice: {
            landing: value as Landing,
            ...value === 'branch' && choice.merge === 'auto' ? {} : { merge: choice.merge },
          },
        })}
      />
      <span className="small">Merged by</span>
      <Select
        label={`Who merges work for ${name}`}
        value={choice.merge ?? ''}
        display={choice.merge ? undefined : 'Choose who merges'}
        options={mergers({ landing: choice.landing })}
        disabled={disabled}
        onChange={({ value }) => onChange({
          choice: {
            ...choice,
            merge: value as Merger,
          },
        })}
      />
    </div>
  )
}
