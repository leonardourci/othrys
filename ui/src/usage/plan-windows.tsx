import type { PlanWindow } from '#workers/provider.ts'
import { runtimeStyle } from '#web-shared/ui/runtime-style.ts'

export const when = ({ at }: { at: string }) => new Date(at).toLocaleString(
  undefined,
  {
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
  },
)

// The window closest to its limit binds the account.
export const bindingWindow = ({ windows }: { windows: PlanWindow[] }) =>
  windows.reduce<PlanWindow | undefined>(
    (
      worst,
      window,
    ) => !worst || window.used > worst.used ? window : worst,
    undefined,
  )

// When the account runs out before its binding window resets; undefined when the window resets first.
export function runsOutBefore({
  windows,
  runsOutAt,
}: {
  windows: PlanWindow[]
  runsOutAt?: string
}) {
  const binding = bindingWindow({ windows })
  const resetsFirst = binding?.resetsAt && runsOutAt
    && Date.parse(binding.resetsAt) <= Date.parse(runsOutAt)

  return resetsFirst ? undefined : runsOutAt
}

export function Bar({
  used,
  label,
  tone,
}: {
  used: number
  label: string
  tone: string
}) {
  return (
    <span
      className={`usage-window-bar block h-1.25 overflow-hidden rounded bg-subtle [&>i]:block [&>i]:h-full [&>i]:rounded [&>i]:bg-usage-tone ${tone}`}
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={used}
    >
      <i
        style={runtimeStyle({
          width: `${Math.min(
            100,
            Math.max(
              0,
              used,
            ),
          )}%`,
        })}
      />
    </span>
  )
}

export function PlanWindowList({
  windows,
  className = '',
}: {
  windows: PlanWindow[]
  className?: string
}) {
  return (
    <span className={`usage-windows flex flex-col gap-1.5 text-meta ${className}`}>
      {windows.map(window => (
        <span key={window.label} className="flex flex-col gap-0.75">
          <span className="flex justify-between gap-2"><span>{window.label}</span><span>{window.used}% used</span></span>
          {window.resetsAt && <span className="opacity-76">Resets {when({ at: window.resetsAt })}</span>}
        </span>
      ))}
    </span>
  )
}
