import type { DeslopProject } from '#deslop/model.ts'
import type { Command } from '#web-connection/connection.ts'
import { ProjectDeslop, type ChangeDeslop, type OpenCard } from '#web-deslop/project-deslop.tsx'
import { ICON_SIZE, Icon } from '#web-shared/icons.tsx'
import { Dialog } from '#web-shared/ui/dialog.tsx'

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
      className={project.config ? 'h-dialog-height w-dialog-wide' : 'w-dialog-wide'}
      close={close}
    >
      <div className="min-h-0 flex-1 overflow-y-auto text-ui">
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
