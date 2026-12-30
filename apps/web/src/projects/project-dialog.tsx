import type { DeslopProject } from '#deslop/model.ts'
import type { Command } from '#web-connection/connection.ts'
import { ProjectDeslop, type ChangeDeslop, type OpenCard } from '#web-deslop/project-deslop.tsx'
import { ICON_SIZE, Icon } from '#web-shared/icons.tsx'
import { Dialog } from '#web-shared/ui/dialog.tsx'
import { InstallCommand } from './install-command.tsx'

export function ProjectDialog({
  project,
  command,
  commandFor,
  changeDeslop,
  openCard,
  notify,
  connected,
  close,
}: {
  project: DeslopProject
  command: Command
  commandFor({ id }: { id: string }): Command
  changeDeslop: ChangeDeslop
  openCard: OpenCard
  notify({ text }: { text: string }): void
  connected: boolean
  close(): void
}) {
  return (
    <Dialog
      title={<span className="flex items-center gap-2"><Icon name="project" size={ICON_SIZE.control} />{project.name}</span>}
      className="h-dialog-height w-dialog-wide"
      close={close}
    >
      <div className="min-h-0 flex-1 overflow-y-auto text-ui">
        <InstallCommand
          project={project.name}
          command={commandFor({ id: project.titans[0]! })}
          notify={notify}
          connected={connected}
        />
        <ProjectDeslop
          project={project}
          command={command}
          commandFor={commandFor}
          change={changeDeslop}
          openCard={openCard}
          notify={notify}
          connected={connected}
        />
      </div>
    </Dialog>
  )
}
