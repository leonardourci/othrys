import { disclosureValue } from '#web-shared/ui/disclosure.ts'
import { useRef, useState, type ReactNode } from 'react'
import type { AgentConfig } from '#workers/model.ts'
import { Button } from '#web-shared/ui/controls.tsx'
import { IconButton } from '#web-shared/ui/icon-button.tsx'
import { ContextMenu, menuPoint } from '#web-shared/ui/menu.tsx'
import { Icon } from '#web-shared/icons.tsx'
import { Tooltip } from '#web-shared/ui/tooltip.tsx'
import { Composer } from '#web-chat/composer.tsx'
import type { ChatDrafts } from '#web-chat/chat-drafts.ts'
import type { Command } from '#web-connection/connection.ts'
import { useAgentLabel } from '#web-agents/agent-label.ts'

const PREVIEW_LENGTH = 60

export function AgentStartLabel({
  agent,
  command,
  connected,
}: {
  agent: AgentConfig
  command: Command
  connected: boolean
}) {
  return `Start · ${useAgentLabel({
    agent,
    command,
    connected,
  })}`
}

export function StartControl({
  label,
  disabled,
  start,
  prompt,
}: {
  label: ReactNode
  disabled: boolean
  start(): void
  prompt(): void
}) {
  const [
    menu,
    setMenu,
  ] = useState<{
    x: number
    y: number
  } | null>(null)

  const trigger = useRef<HTMLButtonElement>(null)

  return (
    <div className="inline-flex">
      <Tooltip
        asChild
        content={label}
      >
        <Button
          variant="primary"
          className="rounded-r-none"
          aria-label="Start worker"
          disabled={disabled}
          onClick={start}
        ><Icon name="play" />Start
        </Button>
      </Tooltip>
      <Button
        variant="primary"
        className="rounded-l-none border-l-gold-ink/20 px-1.5"
        ref={trigger}
        aria-label="More start options"
        aria-haspopup="menu"
        aria-expanded={!!menu}
        disabled={disabled}

        onClick={event => {
          const point = menuPoint({ event })
          setMenu(current => disclosureValue({
            current,
            opened: point,
            closed: null,
            same: () => current !== null,
          }))
        }}
      ><Icon name="chevron_down" />
      </Button>
      {menu && (
        <ContextMenu
          label="Start options"
          at={menu}
          trigger={trigger}
          close={() => setMenu(null)}
        >
          <Button onClick={start}>{label}</Button>
          <Button onClick={prompt}>Start with a prompt</Button>
        </ContextMenu>
      )}
    </div>
  )
}

export function StartComposer({
  titanId,
  storageIdentity,
  card,
  title,
  description,
  project,
  drafts,
  settings,
  unavailable,
  start,
  back,
  command,
  notify,
}: {
  titanId: string
  storageIdentity: string
  card: string
  title: string
  description: string
  project?: string
  drafts: ChatDrafts
  settings: ReactNode
  unavailable: boolean
  start({
    text,
    id,
  }: {
    text: string
    id: string
  }): Promise<void>
  back(): void
  command: Command
  notify({ text }: { text: string }): void
}) {
  const preview = description.trim().replace(
    /\s+/g,
    ' ',
  )
  const clipped = preview.length > PREVIEW_LENGTH ? `${preview.slice(
    0,
    PREVIEW_LENGTH,
  )}…` : preview
  const context = [
    clipped,
    project && `${project} memory`,
  ].filter(Boolean).join(' · ')

  return (
    <div className="flex flex-col gap-1.5">
      <IconButton
        icon="arrow_left"
        label="Back to task"
        size="small"
        onClick={back}
      />
      {context && <p className="truncate text-meta text-muted" aria-label="Start context">{context}</p>}
      <Composer
        limitHeight={false}
        titanId={titanId}
        storageIdentity={storageIdentity}
        card={card}
        title={title}
        drafts={drafts}
        thread={null}
        loadComment={async () => {}}
        settings={settings}
        fieldLabel="Initial prompt"
        placeholder="What should the agent do first?"
        sendLabel="Start agent"
        unavailable={unavailable}
        command={async ({
          name,
          args,
          onChecking,
        }) => {
          if (name !== 'reply') {
            return command({
              name,
              args,
              onChecking,
            })
          }

          await start({
            text: args[1] ?? '',
            id: args[2] ?? crypto.randomUUID(),
          })

          return {}
        }}
        notify={notify}
      />
    </div>
  )
}
