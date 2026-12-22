import { useState, type ReactNode } from 'react'
import type { AgentConfig } from '#workers/model.ts'
import { Button } from '#web-shared/ui/controls.tsx'
import { IconButton } from '#web-shared/ui/icon-button.tsx'
import { ContextMenu, menuPoint } from '#web-shared/ui/menu.tsx'
import { Icon } from '#web-shared/icons.tsx'
import { Tooltip } from '#web-shared/ui/tooltip.tsx'
import { Composer } from '#web-titan/composer.tsx'
import type { ChatDrafts } from '#web-titan/chat-drafts.ts'
import type { Command } from '#web-app/connection.ts'
import { useAgentLabel } from '#web-workers/agent-label.ts'

const PREVIEW_LENGTH = 60

// Rendered only in the tooltip and the menu, so a card reads no model catalog until one opens.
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
  // What Start runs, named in its tooltip and as the menu's first item, since a phone has no tooltip.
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
        aria-label="More start options"
        aria-haspopup="menu"
        aria-expanded={!!menu}
        disabled={disabled}

        onClick={event => setMenu(menuPoint({ event }))}
      ><Icon name="chevron_down" />
      </Button>
      {menu && (
        <ContextMenu label="Start options" at={menu} close={() => setMenu(null)}>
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
