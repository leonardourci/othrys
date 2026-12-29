import { useState } from 'react'
import type { Settings } from '#settings/model.ts'
import { HOST_HEADER } from '#settings/settings.ts'
import { AddMenu } from '#web-shared/ui/add-menu.tsx'
import { NameChips } from '#web-shared/ui/name-chips.tsx'
import type { Save } from './titan-settings.tsx'

export function AllowedHosts({
  settings,
  save,
  connected,
}: {
  settings: Settings
  save: Save
  connected: boolean
}) {
  const [
    query,
    setQuery,
  ] = useState('')
  const { allowedHosts } = settings
  const typed = query.trim().toLowerCase()
  const listed = allowedHosts.includes(typed)
  const setHosts = ({ hosts }: { hosts: string[] }) => void save({ patch: { allowedHosts: hosts } })

  return (
    <NameChips
      label="Allowed host names"
      names={allowedHosts}
      icon="world"
      remove={({ name }) => setHosts({ hosts: allowedHosts.filter(host => host !== name) })}
    >
      <AddMenu
        label="Add host name"
        field="Host name"
        icon="world"
        placeholder="name.tailnet.ts.net"
        items={HOST_HEADER.test(typed) ? [
          {
            key: typed,
            title: typed,
            detail: listed ? 'here' : '',
            icons: ['world'],
            disabled: listed,
          },
        ] : []}
        query={query}
        empty={typed ? 'This is not a host name.' : ''}
        disabled={!connected}
        change={({ query }) => setQuery(query)}
        add={({ key }) => setHosts({
          hosts: [
            ...allowedHosts,
            key,
          ],
        })}
      />
    </NameChips>
  )
}
