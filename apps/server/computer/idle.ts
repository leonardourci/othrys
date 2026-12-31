import { runProcess } from '#app/run-process.ts'

const IDLE_SECONDS = 3
const READ_MS = 5_000
const KEYBOARD_AND_MOUSE_ONLY = 1
const ANY_KEY_PRESS_OR_MOVEMENT = '0xffffffff'
const SINCE_LAST_INPUT = `ObjC.import('CoreGraphics')
$.CGEventSourceSecondsSinceLastEventType(${KEYBOARD_AND_MOUSE_ONLY}, ${ANY_KEY_PRESS_OR_MOVEMENT})`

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
