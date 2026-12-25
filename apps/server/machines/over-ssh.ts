import { runProcess } from '#core/run-process.ts'
import { TitanError } from '#store/errors.ts'
import { platformCommand, readProgram, shellPlatform, stepCommands, type InstallStep } from './install-script.ts'

const STEP_TIMEOUT_MS = 60_000
const REFUSAL_LENGTH = 200
const SSH_FAILED = 255
// The address comes from Tailscale, which vouches for the computer behind it, so its first key is kept; a changed key is refused.
const SSH_OPTIONS = [
  'BatchMode=yes',
  'StrictHostKeyChecking=accept-new',
  'ConnectTimeout=8',
  'ServerAliveInterval=5',
  'LogLevel=ERROR',
].flatMap(option => [
  '-o',
  option,
])
const KEY_CHANGED = /IDENTIFICATION HAS CHANGED|Host key verification failed/
const USER_REFUSED = /Permission denied|Too many authentication failures/

type SshRefusal = 'closed' | 'user'

class SshRefused extends Error {
  readonly why: SshRefusal

  constructor({ why }: { why: SshRefusal }) {
    super(why)
    this.why = why
  }
}

async function run({
  host,
  user,
  command,
  input,
}: {
  host: string
  user?: string
  command: string
  input?: Buffer
}): Promise<string> {
  const {
    status,
    stdout,
    stderr,
  } = await runProcess({
    command: 'ssh',
    args: [
      ...SSH_OPTIONS,
      ...(user ? [
        '-l',
        user,
      ] : []),
      '--',
      host,
      command,
    ],
    input,
    timeout: STEP_TIMEOUT_MS,
  })

  if (status === 0) {
    return stdout
  }

  if (KEY_CHANGED.test(stderr)) {
    throw new TitanError({
      message: `the ssh key of ${host} changed since the last time`,
      code: 'HOST_KEY_CHANGED',
      help: ['Check that it is the same computer, then take its old key out of ~/.ssh/known_hosts'],
    })
  }

  if (status === SSH_FAILED || status === null) {
    throw new SshRefused({ why: USER_REFUSED.test(stderr) ? 'user' : 'closed' })
  }

  throw new TitanError({
    message: stderr.trim().split('\n')[0]!.slice(
      0,
      REFUSAL_LENGTH,
    ) || `othrys-vitals did not start on ${host}`,
    code: 'VITALS_FAILED',
  })
}

// On Windows ssh does not pass on where the copied bytes end, so the computer fetches the program itself.
const inPowerShell = ({ line }: { line: string }) => `powershell -NoProfile -NonInteractive -Command "${line}"`

export async function installOverSsh({
  host,
  user,
  windowsLine,
  onStep,
}: {
  host: string
  user?: string
  windowsLine?: string
  onStep({ step }: { step: InstallStep }): void
}): Promise<SshRefusal | undefined> {
  const ssh = ({
    command,
    input,
  }: {
    command: string
    input?: Buffer
  }) => run({
    host,
    user,
    command,
    input,
  })

  try {
    if (windowsLine) {
      await ssh({ command: inPowerShell({ line: windowsLine }) })

      return undefined
    }

    const uname = await ssh({ command: platformCommand })
    const program = await readProgram({ platform: shellPlatform({ uname: uname.trim() }) })
    const commands = stepCommands({ program })
    await ssh({
      command: commands.copy,
      input: program,
    })
    onStep({ step: 'check' })
    await ssh({ command: commands.check })
    onStep({ step: 'start' })
    await ssh({ command: commands.start })

    return undefined
  } catch (error) {
    if (error instanceof SshRefused) {
      return error.why
    }

    throw error
  }
}
