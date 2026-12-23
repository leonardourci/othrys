import { useRef, useState } from 'react'
import { DEFAULT_VIEW, VIEW_SIZE_LIMITS, viewFor } from '#preferences/view.ts'
import { DEFAULT_REVIEW_MINUTES, pickView } from '#settings/settings.ts'
import type { TitanSummary } from '#core/server-titans.ts'
import type { Command, useTitan } from '#web-app/connection.ts'
import { titanTitle } from '#web-app/view.ts'
import { useSaveView } from '#web-preferences/save-view.ts'
import { TitanLabel } from '#web-titan/titan-title.tsx'
import { ICON_SIZE } from '#web-shared/icons.tsx'
import { Button, NumberField } from '#web-shared/ui/controls.tsx'
import { DisclosureChevron } from '#web-shared/ui/disclosure-chevron.tsx'
import { SettingRow } from '#web-shared/ui/setting-row.tsx'
import { ReviewPreview } from './previews.tsx'
import { useSharedSettings } from './shared-settings.ts'
import { RemoveTitanDialog } from './remove-titan-dialog.tsx'
import { ReviewCadence, type Save } from './titan-settings.tsx'

export type TitanWorkspace = Pick<ReturnType<typeof useTitan>['workspaces'][number],
  'navigation' | 'state' | 'loaded' | 'recovery'>

const WIDTH_SLIDER_MAX = 900
const WIDTH_MAX = 2400

function OwnSettings({
  workspace,
  command,
  notify,
}: {
  workspace: TitanWorkspace
  command: Command
  notify({ text }: { text: string }): void
}) {
  const { state } = workspace
  const settings = useSharedSettings({ titanId: workspace.navigation.titanId })
  const save = useSaveView({
    state,
    command,
    notify,
  })
  const [
    sliding,
    setSliding,
  ] = useState<number>()

  if (!settings) {
    return null
  }

  const view = viewFor({
    state,
    settings: pickView({ view: settings }),
  })

  return (
    <>
      <SettingRow
        icon="reminder"
        label="Recheck interval"
        description="How soon this Titan checks a worker that reported done without an outcome."
        changed={settings.reviewMinutes !== DEFAULT_REVIEW_MINUTES}
        reset={() => save({ patch: { reviewMinutes: DEFAULT_REVIEW_MINUTES } })}
        resetTo={`${DEFAULT_REVIEW_MINUTES} min`}
        preview={<ReviewPreview minutes={sliding ?? settings.reviewMinutes} />}
      >
        <ReviewCadence
          minutes={settings.reviewMinutes}
          save={save}
          slide={({ value }) => setSliding(value)}
        />
      </SettingRow>
      <SettingRow
        icon="chat-width"
        label="Chat width"
        description="How wide this Titan’s chat is. Dragging its edge changes the same width."
        changed={view.titanWidth !== view.defaultTitanWidth}
        reset={() => save({ patch: { titanWidth: null } })}
        resetTo={`${view.defaultTitanWidth} px`}
      >
        <NumberField
          label="Chat width"
          value={view.titanWidth}
          min={VIEW_SIZE_LIMITS.titanWidth.min}
          max={WIDTH_MAX}
          step={1}
          slider={{
            max: WIDTH_SLIDER_MAX,
            initial: DEFAULT_VIEW.titanWidth,
            unit: 'px',
          }}
          onChange={({ value }) => save({ patch: { titanWidth: value } })}
        />
      </SettingRow>
    </>
  )
}

function TitanRow({
  titan,
  workspace,
  hidden,
  toggleHidden,
  remove,
  command,
  notify,
  connected,
  expanded: startsExpanded,
}: {
  titan: TitanSummary
  workspace?: TitanWorkspace
  hidden: boolean
  toggleHidden(): void
  remove(): void
  command: Command
  notify({ text }: { text: string }): void
  connected: boolean
  expanded: boolean
}) {
  const [
    expanded,
    setExpanded,
  ] = useState(startsExpanded)
  const name = titanTitle(titan)

  return (
    <li aria-label={name} className="border-t border-subtle first:border-t-0">
      <div className="flex items-center justify-between gap-2 py-2">
        <Button className="min-w-0 flex-1 justify-start gap-2 text-left" aria-expanded={expanded} onClick={() => setExpanded(open => !open)}>
          <TitanLabel name={titan.name} icon={titan.icon} size={ICON_SIZE.control} />
          <DisclosureChevron expanded={expanded} />
        </Button>
        <Button aria-label={`${hidden ? 'Show' : 'Hide'} ${name}`} disabled={!connected} onClick={toggleHidden}>{hidden ? 'Show' : 'Hide'}</Button>
        <Button aria-label={`Remove ${name}`} disabled={!connected || !workspace?.loaded} onClick={remove}>Remove</Button>
      </div>
      {expanded && workspace?.loaded && (
        <OwnSettings workspace={workspace} command={command} notify={notify} />
      )}
      {expanded && !workspace?.loaded && <p role="status" className="py-2 text-muted">Loading this Titan’s settings…</p>}
    </li>
  )
}

export function TitanRows({
  titans,
  workspaces,
  hidden,
  commandFor,
  leaveTitan,
  openCard,
  save,
  notify,
  connected,
  expanded,
}: {
  titans: TitanSummary[]
  workspaces: TitanWorkspace[]
  hidden: string[]
  commandFor({ id }: { id: string }): Command
  leaveTitan({
    id,
    next,
  }: {
    id: string
    next: string
  }): void
  openCard({
    titanId,
    id,
  }: {
    titanId: string
    id: string
  }): void
  save: Save
  notify({ text }: { text: string }): void
  connected: boolean
  expanded: boolean
}) {
  const [
    removingId,
    setRemovingId,
  ] = useState<string>()
  const heading = useRef<HTMLHeadingElement>(null)
  const removing = titans.find(titan => titan.id === removingId)
  const workspaceOf = ({ id }: { id: string }) =>
    workspaces.find(workspace => workspace.navigation.titanId === id)

  const survivor = titans.find(titan => titan.id !== removingId)

  return (
    <section className="titan-rows my-3 rounded-xl border border-gold-line p-4" aria-label="Titans">
      <h2 ref={heading} tabIndex={-1}>Titans</h2>
      <ul className="mt-2">
        {titans.map(titan => (
          <TitanRow
            key={titan.id}
            titan={titan}
            workspace={workspaceOf({ id: titan.id })}
            hidden={hidden.includes(titan.id)}
            toggleHidden={() => save({
              patch: {
                hiddenTitans: hidden.includes(titan.id)
                  ? hidden.filter(id => id !== titan.id)
                  : [
                    ...hidden,
                    titan.id,
                  ],
              },
            })}
            remove={() => setRemovingId(titan.id)}
            command={commandFor({ id: titan.id })}
            notify={notify}
            connected={connected}
            expanded={expanded}
          />
        ))}
      </ul>
      {removing && (
        <RemoveTitanDialog
          titan={removing}
          last={titans.length === 1}
          unreadable={Boolean(workspaceOf({ id: removing.id })?.recovery)}
          cards={Object.values(workspaceOf({ id: removing.id })?.state.cards ?? {})}
          command={commandFor({ id: survivor?.id ?? removing.id })}
          starts={() => {
            if (survivor) {
              leaveTitan({
                id: removing.id,
                next: survivor.id,
              })
            }
          }}
          openCard={({ id }) => openCard({
            titanId: removing.id,
            id,
          })}
          close={() => setRemovingId(undefined)}
          removed={() => heading.current?.focus()}
        />
      )}
    </section>
  )
}
