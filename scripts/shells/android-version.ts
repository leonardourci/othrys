export function androidVersionCode({ label }: { label: string }): number {
  const parts = /^v(\d+)\.(\d+)\.(\d+)(?:-canary\.(\d+))?$/.exec(label)

  if (!parts) {
    throw new Error('Android builds need a release or canary version')
  }

  const [
    , major,
    minor,
    patch,
    canary,
  ] = parts
  const code = Number(major) * 100_000_000 + Number(minor) * 1_000_000
    + Number(patch) * 10_000 + Number(canary ?? 9999)

  if (Number(minor) >= 100 || Number(patch) >= 100 || Number(canary ?? 0) >= 9999
    || !Number.isSafeInteger(code) || code < 1 || code > 2_100_000_000) {
    throw new Error('Android version exceeds the versionCode allocation')
  }

  return code
}
