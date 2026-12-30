import type { ReactNode } from 'react'
import type { TitanSummary } from '#connection/server-titans.ts'
import { ICON_SIZE, Icon } from '#web-shared/icons.tsx'
import { Button } from '#web-shared/ui/controls.tsx'
import { ContextMenu } from '#web-shared/ui/menu.tsx'
import { WaitingCount } from '#web-shared/ui/waiting-count.tsx'
import { titanTitle } from '#web-app/view.ts'
import { useHypnosView } from '#web-hypnos/view.tsx'
import { HypnosRulesMenuItem } from '#web-hypnos/rules-window.tsx'

export interface TitanMenuPlace {
  titan: string
  at: {
    x: number
    y: number
  }
  opener: HTMLElement
}

function MenuTitle({ titan }: { titan: TitanSummary }) {
  return <p className="px-2.5 pt-1 pb-1.5 text-meta font-bold tracking-eyebrow text-muted uppercase">{titanTitle(titan)}</p>
}

export function OtherTitanMenu({
  titan,
  connected,
  openProject,
  addProject,
}: {
  titan: TitanSummary
  connected: boolean
  openProject({
    titan,
    path,
  }: {
    titan: string
    path: string
  }): void
  addProject({ titan }: { titan: string }): void
}) {
  return (
    <>
      <div className="project-list flex max-h-76.5 min-h-0 flex-col overflow-y-auto" role="group" aria-label="Projects">
        {titan.projects.map(project => (
          <Button
            key={project.name}
            role="menuitem"
            tabIndex={-1}
            variant="menu-choice"
            className="w-full flex-none"
            onClick={() => openProject({
              titan: titan.id,
              path: project.name,
            })}
          >
            <span>{project.name}</span>
            <span className="flex-none!"><WaitingCount count={project.needsYou} /></span>
          </Button>
        ))}
      </div>
      <Button
        role="menuitem"
        tabIndex={-1}
        variant="menu-choice"
        className="w-full flex-none text-gold"
        disabled={!connected}
        onClick={() => addProject({ titan: titan.id })}
      >
        <Icon name="plus" size={ICON_SIZE.inline} />
        <span>Add project</span>
      </Button>
    </>
  )
}

export function TitanMenu({
  titan,
  at,
  opener,
  close,
  rename,
  changeIcon,
  children,
}: {
  titan: TitanSummary
  at: TitanMenuPlace['at']
  opener: HTMLElement
  close(): void
  rename(): void
  changeIcon(): void
  children: ReactNode
}) {
  const hypnos = useHypnosView()

  return (
    <ContextMenu
      label={`${titanTitle(titan)} menu`}
      at={at}
      contextTrigger={{ current: opener }}
      close={close}
    >
      <MenuTitle titan={titan} />
      <Button
        role="menuitem"
        tabIndex={-1}
        variant="menu-choice"
        className="w-full flex-none"
        onClick={rename}
      >
        <Icon name="edit" size={ICON_SIZE.inline} />
        <span>Rename</span>
      </Button>
      <Button
        role="menuitem"
        tabIndex={-1}
        variant="menu-choice"
        className="w-full flex-none"
        onClick={changeIcon}
      >
        <Icon name={titan.icon ?? 'titan'} size={ICON_SIZE.inline} />
        <span>Change icon</span>
      </Button>
      <div className="border-t border-line" />
      <HypnosRulesMenuItem titanId={titan.id} />
      <Button
        role="menuitem"
        tabIndex={-1}
        variant="menu-choice"
        className="w-full flex-none"
        onClick={() => hypnos.openSummary({ titanId: titan.id })}
      >
        <Icon name="summary" size={ICON_SIZE.inline} />
        <span>Hypnos summary</span>
      </Button>
      {children}
    </ContextMenu>
  )
}
