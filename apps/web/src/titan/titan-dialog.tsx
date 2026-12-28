import { useState } from 'react'
import type { TitanSummary } from '#connection/server-titans.ts'
import { DEFAULT_VIEW, VIEW_SIZE_LIMITS, viewFor } from '#preferences/view.ts'
import { DEFAULT_REVIEW_MINUTES, pickView } from '#settings/settings.ts'
import type { Command, useTitan } from '#web-connection/connection.ts'
import { titanTitle } from '#web-app/view.ts'
import { TitanDeslop } from '#web-deslop/titan-deslop.tsx'
import { useSaveView } from '#web-preferences/save-view.ts'
import { ReviewPreview } from '#web-settings/previews.tsx'
import { useSharedSettings } from '#web-settings/shared-settings.ts'
import { ReviewCadence } from '#web-settings/titan-settings.tsx'
import { ICON_SIZE } from '#web-shared/icons.tsx'
import { Button, NumberField, Switch } from '#web-shared/ui/controls.tsx'
import { Dialog } from '#web-shared/ui/dialog.tsx'
import { SettingRow } from '#web-shared/ui/setting-row.tsx'
import { TitanLabel } from '#web-titan/titan-title.tsx'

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
        changed={state.view?.titanWidth !== undefined}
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

export function TitanDialog({
  titan,
  workspace,
  hidden,
  toggleHidden,
  remove,
  command,
  notify,
  connected,
  close,
}: {
  titan: TitanSummary
  workspace?: TitanWorkspace
  hidden: boolean
  toggleHidden(): unknown
  remove(): void
  command: Command
  notify({ text }: { text: string }): void
  connected: boolean
  close(): void
}) {
  const name = titanTitle(titan)

  return (
    <Dialog
      title={<span className="flex items-center gap-2"><TitanLabel name={titan.name} icon={titan.icon} size={ICON_SIZE.control} /></span>}
      className="w-dialog-wide"
      close={close}
    >
      <div className="settings-page min-h-0 overflow-y-auto pb-4 text-ui settings-columns [&>:first-child]:border-t-0">
        {workspace?.loaded
          ? <OwnSettings workspace={workspace} command={command} notify={notify} />
          : <p role="status" className="px-5 py-4 text-muted">Loading this Titan’s settings…</p>}
        <SettingRow
          icon="show"
          label="Show in the top bar"
          description="A hidden Titan stops when its turn ends and goes on when you show it again."
        >
          <Switch
            label="Show in the top bar"
            caption="Show"
            checked={!hidden}
            disabled={!connected}
            onChange={toggleHidden}
          />
        </SettingRow>
        <TitanDeslop
          titanId={titan.id}
          command={command}
          notify={notify}
          connected={connected}
        />
        <div className="border-t border-subtle px-5 pt-4">
          <Button
            className="-ml-2.25 text-red"
            disabled={!connected || !workspace?.loaded}
            onClick={remove}
          >{`Remove ${name}`}
          </Button>
        </div>
      </div>
    </Dialog>
  )
}
