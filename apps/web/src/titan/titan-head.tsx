import { disclosureValue } from '#web-shared/ui/disclosure.ts'
import { TITAN_MARK } from '#titan/titan-names.ts'
import { titanTitle } from '#web-app/view.ts'
import { Button } from '#web-shared/ui/controls.tsx'
import { IconPicker } from '#web-shared/ui/icon-picker.tsx'
import { ICON_SIZE, Icon } from '#web-shared/icons.tsx'
import { ContextMenu,menuPoint,opensMenu } from '#web-shared/ui/menu.tsx'
import { useCallback,useRef,useState,type ReactNode } from 'react'
import { TITAN_ICONS,TitanNameEditor,type TitanIdentity } from './titan-title.tsx'
import { useWorkspaceViewport } from '#web-app/workspace-viewport.tsx'
import { phoneLayout } from '#web-shared/card-sizing.ts'

export function TitanHead({
  name,
  icon = TITAN_MARK,
  taken,
  editTitan,
  connected,
  children,
}: {
  name: string
  icon?: string
  taken: string[]
  editTitan?({
    name,
    icon,
  }: TitanIdentity): void
  connected: boolean
  children: ReactNode
}) {
  const [
    editing,
    setEditing,
  ] = useState(false)
  const [
    menu,
    setMenu,
  ] = useState<{
    x: number
    y: number
  } | null>(null)
  const closeMenu = useCallback(
    () => setMenu(null),
    [],
  )
  const trigger = useRef<HTMLElement>(null)
  const viewport = useWorkspaceViewport()
  const phone = phoneLayout({ width: viewport.width })
  const canEdit = !!editTitan && connected && !phone

  const openMenu = ({ event }: { event: Parameters<typeof menuPoint>[0]['event'] & { preventDefault(): void } }) => {
    event.preventDefault()
    const point = menuPoint({ event })
    setMenu(current => disclosureValue({
      current,
      opened: point,
      closed: null,
      same: () => current !== null,
    }))
  }

  return (
    <header
      ref={trigger}
      className="titan-head flex shrink-0 items-center justify-start gap-2 border-b border-line px-3.5 py-2.5 font-brand text-pane font-bold [&_.titan-name-editor]:max-w-90 [&_.titan-name-editor]:flex-1 [&_.titan-name-field_.input]:text-ui [&_strong]:min-w-0 [&_strong]:truncate [&_strong]:font-weight-inherit"
      onContextMenu={event => canEdit && openMenu({ event })}
      onKeyDown={event => canEdit && opensMenu({ event }) && openMenu({
        event: {
          preventDefault: () => event.preventDefault(),
          currentTarget: event.currentTarget,
        },
      })}
    >
      {!phone && (editing && editTitan ? (
        <TitanNameEditor
          saved={{
            name,
            icon,
          }}
          taken={taken}
          iconSize={ICON_SIZE.brand}
          save={({
            name,
            icon,
          }) => {
            setEditing(false); editTitan({
              name,
              icon,
            })
          }}
          cancel={() => setEditing(false)}
        />
      ) : (
        <>
          {canEdit ? (
            <IconPicker
              label="Change icon"
              value={icon}
              choices={TITAN_ICONS}
              size={ICON_SIZE.brand}
              pick={({ icon }) => editTitan({
                name,
                icon,
              })}
            />
          ) : <Icon name={icon} size={ICON_SIZE.brand} />}
          <Button
            className="titan-title -ml-1.5 min-h-0 min-w-0 justify-start px-1.5 py-0.5 text-inherit-size"
            disabled={!canEdit}
            title="Click to edit"
            aria-label={`Edit ${titanTitle({ name })}`}
            onClick={() => setEditing(true)}
          ><span className={name ? 'titan-label' : 'titan-label muted'}>{titanTitle({ name })}</span>
          </Button>
        </>
      ))}
      {children}
      {!phone && menu && (
        <ContextMenu
          label={`${titanTitle({ name })} menu`}
          at={menu}
          contextTrigger={trigger}
          close={closeMenu}
        >
          <Button onClick={() => setEditing(true)}>Edit</Button>
        </ContextMenu>
      )}
    </header>
  )
}
