import type { ReleaseLine } from '#cli/version.ts'

const STABLE = 9999

export function androidVersionCode({
  major,
  minor,
  patch,
  merges,
}: Omit<ReleaseLine, 'merges'> & { merges?: number }): number {
  const build = merges ?? STABLE
  const code = major * 100_000_000 + minor * 1_000_000 + patch * 10_000 + build

  if (minor >= 100 || patch >= 100 || (merges ?? 0) >= STABLE
    || !Number.isSafeInteger(code) || code < 1 || code > 2_100_000_000) {
    throw new Error('Android version exceeds the versionCode allocation')
  }

  return code
}
