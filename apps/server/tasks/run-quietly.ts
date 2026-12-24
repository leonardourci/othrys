import { runFile } from '#core/run-process.ts'

const LOWEST_PRIORITY = '19'
const OUTPUT_LIMIT = 64 * 1024 * 1024

export type RunQuietly = ({
  command,
  args,
}: {
  command: string
  args: string[]
}) => Promise<string>

export const quietRunner = ({ signal }: { signal?: AbortSignal } = {}): RunQuietly => async ({
  command,
  args,
}) => {
  const { stdout } = await runFile({
    command: 'nice',
    args: [
      '-n',
      LOWEST_PRIORITY,
      command,
      ...args,
    ],
    options: {
      signal,
      maxBuffer: OUTPUT_LIMIT,
    },
  })

  return stdout
}
