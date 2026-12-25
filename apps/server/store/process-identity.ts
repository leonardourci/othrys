import { runFile } from '#core/run-process.ts'

export async function processStart({
  pid,
  localTime: legacyAgentHostTime = false,
}: {
  pid: number
  localTime?: boolean
}): Promise<string | null> {
  try {
    const { stdout } = await runFile({
      command: '/bin/ps',
      args: [
        '-o',
        'lstart=',
        '-p',
        String(pid),
      ],
      options: {
        timeout: 2000,
        env: {
          ...process.env,
          TZ: legacyAgentHostTime ? process.env.TZ : 'UTC',
          LC_ALL: 'C',
        },
      },
    })

    return stdout.trim() || null
  } catch (error) {
    if ((error as { code?: number }).code === 1) {
      return null
    }

    throw error
  }
}

export async function processOwner({ pid }: { pid: number }): Promise<number | null> {
  try {
    const { stdout } = await runFile({
      command: '/bin/ps',
      args: [
        '-o',
        'uid=',
        '-p',
        String(pid),
      ],
      options: { timeout: 2000 },
    })

    return Number(stdout.trim())
  } catch (error) {
    if ((error as { code?: number }).code === 1) {
      return null
    }

    throw error
  }
}
