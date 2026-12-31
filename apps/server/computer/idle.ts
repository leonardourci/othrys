import { runProcess } from '#app/run-process.ts'

const IDLE_SECONDS = 3
const READ_MS = 5_000
// KEEP: 1 stands for the keyboard and mouse themselves, without what the driver sends to a window, and 0xffffffff for any key, press or movement.
const SINCE_LAST_INPUT = `ObjC.import('CoreGraphics')
$.CGEventSourceSecondsSinceLastEventType(1, 0xffffffff)`

export async function ownerIsIdle(): Promise<boolean> {
  const {
    status,
    stdout,
  } = await runProcess({
    command: 'osascript',
    args: [
      '-l',
      'JavaScript',
      '-e',
      SINCE_LAST_INPUT,
    ],
    timeout: READ_MS,
  })

  return status === 0 && Number(stdout) >= IDLE_SECONDS
}
