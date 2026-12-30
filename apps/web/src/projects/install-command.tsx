import { useEffect, useState } from 'react'
import type { Command } from '#web-connection/connection.ts'
import { usePageProjects } from '#web-settings/shared-settings.ts'
import { useCachedList } from '#web-shared/cached-list.ts'
import { Input } from '#web-shared/ui/controls.tsx'
import { SettingRow } from '#web-shared/ui/setting-row.tsx'

const LABEL = 'Install command'

export function InstallCommand({
  project,
  command,
  notify,
  connected,
}: {
  project: string
  command: Command
  notify({ text }: { text: string }): void
  connected: boolean
}) {
  const saved = usePageProjects()[project]?.install ?? ''
  const { value: lockFile } = useCachedList<string>({
    key: `project-install:${project}`,
    connected,
    open: true,
    fetch: async () => {
      const shown = await command({
        name: 'project',
        args: [
          'show',
          project,
        ],
      })

      return typeof shown.lockFileInstall === 'string' ? shown.lockFileInstall : ''
    },
  })
  const [
    typed,
    setTyped,
  ] = useState<string>()
  // KEEP: what was typed stays until the saved command arrives, so the field never shows the old one again in between.
  useEffect(
    () => setTyped(undefined),
    [saved],
  )

  const save = async ({ install }: { install: string }) => {
    try {
      await command({
        name: 'project',
        args: [
          'set',
          project,
          '--install',
          install,
          '--event-id',
          crypto.randomUUID(),
        ],
      })
    } catch (error) {
      setTyped(undefined)
      notify({ text: (error as Error).message })
    }
  }

  const finish = () => {
    const install = typed?.trim()

    if (install === undefined || install === saved) {
      setTyped(undefined)

      return
    }

    setTyped(install)
    void save({ install })
  }

  return (
    <SettingRow
      icon="terminal"
      label={LABEL}
      description="Brings back the packages of a task that was idle for a day, before its agent starts."
      changed={saved !== ''}
      reset={() => void save({ install: '' })}
      resetTo={lockFile || undefined}
    >
      <Input
        className="w-full font-mono text-code"
        aria-label={LABEL}
        value={typed ?? saved}
        placeholder={lockFile || 'No lock file found'}
        spellCheck={false}
        disabled={!connected}
        onChange={event => setTyped(event.target.value)}
        onBlur={finish}
        onKeyDown={event => {
          if (event.key === 'Enter') {
            event.currentTarget.blur()
          }
        }}
      />
    </SettingRow>
  )
}
