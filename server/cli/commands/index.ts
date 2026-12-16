import type { Command } from '#cli/define-command.ts'
import { dispatchCommand } from './dispatch.ts'

export const COMMANDS: Command[] = [dispatchCommand]

export const definedCommand = ({ name }: { name?: string }): Command | undefined =>
  COMMANDS.find(command => command.name === name)
