import type { ReactNode } from 'react'

export function ProgressRing({
  value,
  label,
  children,
}: {
  value?: number
  label: string
  children: ReactNode
}) {
  const percentage = value === undefined ? undefined : Math.max(
    0,
    Math.min(
      100,
      value,
    ),
  )

  return (
    <span className="relative inline-flex shrink-0">
      {children}
      {percentage !== undefined && (
        <svg
          className="pointer-events-none absolute inset-0 size-full -rotate-90"
          viewBox="0 0 32 32"
          role="progressbar"
          aria-label={label}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(percentage)}
        >
          <circle
            cx="16"
            cy="16"
            r="14"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            className="text-line"
          />
          <circle
            cx="16"
            cy="16"
            r="14"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            className="text-gold"
            pathLength="100"
            strokeDasharray="100"
            strokeDashoffset={100 - percentage}
            strokeLinecap="round"
          />
        </svg>
      )}
    </span>
  )
}
