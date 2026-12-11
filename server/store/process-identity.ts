import { execFileSync } from 'node:child_process'

export function processStart({
  pid,
  localTime: legacyAgentHostTime = false,
}: {
  pid: number
  localTime?: boolean
}): string | null {
  try {
    return execFileSync(
      '/bin/ps',
      [
        '-o',
        'lstart=',
        '-p',
        String(pid),
      ],
      {
        encoding: 'utf8',
        timeout: 2000,
        stdio: [
          'ignore',
          'pipe',
          'ignore',
        ],
        env: {
          ...process.env,
          ...legacyAgentHostTime ? {} : { TZ: 'UTC' },
          LC_ALL: 'C',
        },
      },
    ).trim() || null
  } catch (error) {
    if ((error as { status?: number }).status === 1) {
      return null
    }

    throw error
  }
}
