import { agentsCommand } from './agents.ts'
import type { Command } from '#cli/define-command.ts'
import { pause, resume } from './pause.ts'
import { dispatchCommand } from './dispatch.ts'
import { usageCommand } from './usage.ts'
import { checkUpgradeCommand } from './check-upgrade.ts'
import { cleanCommand } from './clean.ts'
import { drawingCommand } from './drawing.ts'
import { githubCommand } from './github.ts'
import { polisCommand } from './polis.ts'
import { machineCommand, machinesCommand } from './machines.ts'

export const COMMANDS: Command[] = [
  agentsCommand,
  dispatchCommand,
  usageCommand,
  pause,
  resume,
  checkUpgradeCommand,
  cleanCommand,
  drawingCommand,
  githubCommand,
  polisCommand,
  machinesCommand,
  machineCommand,
]

export const definedCommand = ({ name }: { name?: string }): Command | undefined =>
  COMMANDS.find(command => command.name === name)
