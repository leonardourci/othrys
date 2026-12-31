import type { ToolHook } from '#agents/provider.ts'
import { hookProgramPath } from '#setup/hook-program.ts'
import { OTHRYS_ROOT } from '#store/installation.ts'
import { driverInstalled, driverRunsHere } from './driver.ts'

const TIMEOUT_SECONDS = 3

// An agent reaches the driver through Othrys, where the rules are, so its own command stays closed.
export const driverGuard = (): ToolHook[] => driverRunsHere() && driverInstalled() ? [
  {
    matcher: 'Bash',
    hooks: [
      'Bash(*cua-driver*)',
      'Bash(*CuaDriver*)',
    ].map(rule => ({
      type: 'command',
      command: hookProgramPath(),
      args: [
        'claude',
        'PreToolUse',
        OTHRYS_ROOT,
      ],
      timeout: TIMEOUT_SECONDS,
      if: rule,
    })),
  },
] : []
