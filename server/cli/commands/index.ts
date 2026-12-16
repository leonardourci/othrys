import type { Command } from '#cli/define-command.ts'
import { dispatchCommand } from './dispatch.ts'

export const COMMANDS: Command[] = [dispatchCommand]
