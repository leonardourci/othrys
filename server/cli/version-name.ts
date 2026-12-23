// A canary is named by its merge minute in UTC, with its short commit when an earlier merge shares that minute.
export const DATED_CANARY = /^canary-(\d{4})-(\d{2})-(\d{2})-(\d{2})(\d{2})(?:-([0-9a-f]{7}))?$/

const SHORT_COMMIT = 7

export function datedCanaryLabel({
  at,
  commit,
}: {
  at: Date
  commit?: string
}) {
  const utc = at.toISOString()
  const minute = `canary-${utc.slice(
    0,
    10,
  )}-${utc.slice(
    11,
    13,
  )}${utc.slice(
    14,
    16,
  )}`

  return commit ? `${minute}-${commit.slice(
    0,
    SHORT_COMMIT,
  )}` : minute
}

export function canaryTime({ label }: { label: string }): Date | undefined {
  const parts = DATED_CANARY.exec(label)

  return parts ? new Date(Date.UTC(
    Number(parts[1]),
    Number(parts[2]) - 1,
    Number(parts[3]),
    Number(parts[4]),
    Number(parts[5]),
  )) : undefined
}

export const isCanary = ({ label }: { label: string }) => DATED_CANARY.test(label) || label.includes('-canary.')

// What people read: a dated canary as its merge time in their own time zone, anything else as its label.
export function versionName({
  label,
  timeZone,
}: {
  label: string
  timeZone?: string
}): string {
  const at = canaryTime({ label })

  return at ? `Canary ${at.toLocaleString(
    undefined,
    {
      dateStyle: 'medium',
      timeStyle: 'short',
      timeZone,
    },
  )}` : label
}

// Text that names versions, such as `Upgraded to canary-2026-12-22-2109`, with each dated canary in local time.
export const namedVersions = ({ text }: { text: string }) => text.replace(
  /\bcanary-\d{4}-\d{2}-\d{2}-\d{4}(?:-[0-9a-f]{7})?\b/g,
  label => versionName({ label }),
)

// The Mac build number: the merge minute in UTC as YYMMDDHHMM, so later canaries always count higher.
export function canaryBuildNumber({ label }: { label: string }): string | undefined {
  const parts = DATED_CANARY.exec(label)

  return parts ? `${parts[1]!.slice(2)}${parts[2]}${parts[3]}${parts[4]}${parts[5]}` : undefined
}
