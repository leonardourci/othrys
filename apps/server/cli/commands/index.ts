import { drawingsCommand } from './drawings.ts'
import { notifyCommand } from './notify.ts'
import { agentsCommand } from './agents.ts'
import { hypnosCommand } from './hypnos.ts'
import { scheduleCommand } from './schedule.ts'
import type { Command } from '#cli/define-command.ts'
import { pause, resume } from './pause.ts'
import { dispatchCommand } from './dispatch.ts'
import { usageCommand } from './usage.ts'
import { checkUpgradeCommand } from './check-upgrade.ts'
import { cleanCommand } from './clean.ts'
import { computerCommand } from './computer.ts'
import { drawingCommand } from './drawing.ts'
import { deslopCommand } from './deslop.ts'
import { githubCommand } from './github.ts'
import { machineCommand, machinesCommand } from './machines.ts'

export const COMMANDS: Command[] = [
  hypnosCommand,
  notifyCommand,
  agentsCommand,
  scheduleCommand,
  dispatchCommand,
  usageCommand,
  pause,
  resume,
  checkUpgradeCommand,
  cleanCommand,
  computerCommand,
  drawingCommand,
  drawingsCommand,
  githubCommand,
  deslopCommand,
  machinesCommand,
  machineCommand,
]

export const definedCommand = ({ name }: { name?: string }): Command | undefined =>
  COMMANDS.find(command => command.name === name)
